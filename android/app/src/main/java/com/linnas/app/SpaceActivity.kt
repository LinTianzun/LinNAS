package com.linnas.app

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.Editable
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import coil.load
import com.google.android.material.materialswitch.MaterialSwitch
import com.linnas.app.space.SpaceNotifyConfig
import com.linnas.app.space.SpaceNotifyPermission
import com.linnas.app.space.SpaceNotifyScheduler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.io.InputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

/**
 * 对话空间:同一账号的 Web 与 Android 之间的私人收件箱。
 *
 * 纯代码生成视图,复用 [ScreenUi] / [Sheet] 的视觉体系;打开时拉最近 50 条,
 * 随后用 SSE(/api/space/events)实时补齐,断线时回退到 10 秒前台轮询。
 * 支持关键词搜索、引用回复、失败重试;附件走分块上传,图片可预览,
 * 视频/音频交给 [PlayerActivity] 站内播放。
 */
class SpaceActivity : AppCompatActivity() {

    companion object {
        fun start(ctx: Context) {
            ctx.startActivity(Intent(ctx, SpaceActivity::class.java))
        }
    }

    private val client = LinNasClient()
    private val messages = mutableListOf<SpaceMessage>()
    private val pending = mutableListOf<PendingSend>()
    private val rowViews = mutableMapOf<Long, View>()
    private var cursor = 0L
    private var loaded = false
    private var syncJob: Job? = null
    private var sse: SpaceEventStream? = null
    @Volatile private var sseActive = false
    @Volatile private var sseGeneration = 0
    private var pulling = false
    private var sending = false
    private var reportedSeq = 0L

    // ---- 搜索 ----
    private var searchJob: Job? = null
    private var searchMode = false
    private var searchQuery = ""
    private val searchResults = mutableListOf<SpaceMessage>()
    private lateinit var searchBar: LinearLayout
    private lateinit var searchInput: EditText

    // ---- 引用回复 ----
    private var replyTarget: SpaceMessage? = null
    private lateinit var replyBar: LinearLayout
    private lateinit var replyLabel: TextView

    private lateinit var scroll: ScrollView
    private lateinit var box: LinearLayout
    private lateinit var input: EditText
    private lateinit var sendBtn: Button
    private lateinit var progressRow: LinearLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var progressText: TextView

    /** 发送失败待重试:复用同一 clientId,服务端按 clientId 幂等。 */
    private class PendingSend(
        val text: String,
        val clientId: String,
        val replyTo: Long,
        val replyPreview: String,
        var attachment: SpaceAttachment? = null,
        val sourceUri: Uri? = null,
        val mime: String = "",
        val name: String = "",
    )

    private val pickFiles =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
            if (uris.isEmpty()) return@registerForActivityResult
            lifecycleScope.launch {
                for (uri in uris) uploadOne(uri)
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        // Android 13+:进入对话空间时按需申请通知权限,供后台新消息提醒使用。
        SpaceNotifyPermission.requestIfNeeded(this)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ThemeColors.color(this@SpaceActivity, R.attr.lInk))
        }

        // ---- 顶栏 ----
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            setPadding(dp(8), dp(4), dp(8), dp(4))
        }
        bar.addView(
            ScreenUi.headerTextButton(this, "返回") { finish() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        bar.addView(
            ScreenUi.text(this, "对话空间", R.dimen.text_lg, R.attr.lText, bold = true, maxLines = 1, ellipsize = true).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(4), 0, dp(4), 0)
            },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        bar.addView(
            ScreenUi.headerTextButton(this, "搜索") { openSearch() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        bar.addView(
            ScreenUi.headerTextButton(this, "管理") { showManage() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        bar.addView(
            ScreenUi.headerTextButton(this, "刷新") {
                lifecycleScope.launch { loadLatest() }
            },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        root.addView(bar)
        root.addView(
            View(this).apply { setBackgroundResource(R.drawable.bg_divider) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply {
                setMargins(dp(16), 0, dp(16), 0)
            },
        )

        // ---- 搜索条(默认隐藏) ----
        searchBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(12), dp(4), dp(12), dp(4))
        }
        searchInput = EditText(this).apply {
            hint = "搜索消息或附件名…"
            setSingleLine(true)
            setHintTextColor(ThemeColors.color(this@SpaceActivity, R.attr.lTextDim))
            setTextColor(ThemeColors.color(this@SpaceActivity, R.attr.lText))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, ScreenUi.sp(this@SpaceActivity, R.dimen.text_sm))
            setBackgroundResource(R.drawable.bg_sheet_input)
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        searchInput.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) = scheduleSearch()
        })
        searchBar.addView(
            searchInput,
            LinearLayout.LayoutParams(0, dp(40), 1f),
        )
        searchBar.addView(
            ScreenUi.headerTextButton(this, "取消") { closeSearch() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        root.addView(searchBar)

        // ---- 消息区 ----
        scroll = ScrollView(this).apply {
            isFillViewport = true
            isVerticalScrollBarEnabled = false
        }
        box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.BOTTOM
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        scroll.addView(
            box,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ),
        )
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // ---- 上传进度 ----
        progressRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(16), dp(4), dp(16), 0)
        }
        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progress = 0
            layoutParams = LinearLayout.LayoutParams(0, dp(4), 1f)
        }
        progressText = ScreenUi.text(this, "", R.dimen.text_caption, R.attr.lTextDim)
        progressRow.addView(progressText)
        progressRow.addView(
            progressBar,
            LinearLayout.LayoutParams(0, dp(4), 1f).apply { marginStart = dp(8) },
        )
        root.addView(progressRow)

        // ---- 引用条(默认隐藏) ----
        replyBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setBackgroundColor(ThemeColors.color(this@SpaceActivity, R.attr.lSurfaceHigh))
            setPadding(dp(16), dp(6), dp(8), dp(6))
        }
        replyLabel = ScreenUi.text(this, "", R.dimen.text_caption, R.attr.lTextDim, maxLines = 1, ellipsize = true)
        replyBar.addView(
            replyLabel,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        replyBar.addView(
            ScreenUi.headerTextButton(this, "取消") { clearReply() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        root.addView(replyBar)

        // ---- 输入区 ----
        val composer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.BOTTOM
            setPadding(dp(12), dp(8), dp(12), dp(12))
        }
        composer.addView(
            ImageView(this).apply {
                setImageResource(R.drawable.ic_upload)
                imageTintList = ThemeColors.csl(this@SpaceActivity, R.attr.lPrimary)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "发送文件"
                setPadding(dp(8), dp(8), dp(8), dp(8))
                background = ScreenUi.borderlessBackground(this@SpaceActivity)
                setOnClickListener { pickFiles.launch(arrayOf("*/*")) }
            },
            LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(8) },
        )
        input = EditText(this).apply {
            hint = "输入消息…"
            setHintTextColor(ThemeColors.color(this@SpaceActivity, R.attr.lTextDim))
            setTextColor(ThemeColors.color(this@SpaceActivity, R.attr.lText))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, ScreenUi.sp(this@SpaceActivity, R.dimen.text_sm))
            setBackgroundResource(R.drawable.bg_sheet_input)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            maxLines = 4
            minLines = 1
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        }
        composer.addView(
            input,
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        sendBtn = Button(this).apply {
            text = "发送"
            isAllCaps = false
            setTextColor(ThemeColors.color(this@SpaceActivity, R.attr.lOnPrimary))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, ScreenUi.sp(this@SpaceActivity, R.dimen.text_sm))
            minWidth = 0
            minHeight = 0
            stateListAnimator = null
            backgroundTintList = null
            setBackgroundResource(R.drawable.bg_button_primary)
            setPadding(dp(16), 0, dp(16), 0)
            setOnClickListener { sendText() }
        }
        composer.addView(
            sendBtn,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40)).apply { marginStart = dp(8) },
        )
        root.addView(composer)

        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        syncJob = lifecycleScope.launch {
            loadLatest()
            startSse()
            // SSE 正常时只靠推送;断线后此循环以 10 秒间隔兜底补齐。
            while (isActive) {
                delay(10_000)
                if (!sseActive) pull()
            }
        }
    }

    override fun onStop() {
        closeRealtime()
        syncJob?.cancel()
        syncJob = null
        searchJob?.cancel()
        searchJob = null
        super.onStop()
    }

    override fun onDestroy() {
        closeRealtime()
        super.onDestroy()
    }

    /** 关闭 SSE 订阅;递增代号让旧连接的回调失效。 */
    private fun closeRealtime() {
        sseGeneration++
        sse?.close()
        sse = null
        sseActive = false
    }

    /** 首屏加载完成后建立 SSE;失败或断开时由前台轮询兜底。 */
    private fun startSse() {
        if (sse != null || isFinishing || isDestroyed) return
        val gen = ++sseGeneration
        sseActive = true
        sse = client.spaceSubscribe(
            after = cursor,
            onEvent = { type, seq ->
                runOnUiThread {
                    if (gen != sseGeneration || isFinishing || isDestroyed) return@runOnUiThread
                    when (type) {
                        "delete" -> {
                            if (messages.removeAll { it.seq == seq }) {
                                if (replyTarget?.seq == seq) clearReply()
                                render()
                            }
                        }
                        "message", "catchup" -> lifecycleScope.launch { pull() }
                    }
                }
            },
            onClosed = {
                runOnUiThread {
                    if (gen == sseGeneration) {
                        sse = null
                        sseActive = false
                    }
                }
            },
        )
    }

    // ---- 数据 ----

    private suspend fun reportRead() {
        val seq = cursor
        if (seq <= 0 || seq <= reportedSeq) return
        try {
            withContext(Dispatchers.IO) { client.spaceMarkRead(seq) }
            reportedSeq = maxOf(reportedSeq, seq)
        } catch (_: Exception) {
            // 已读上报失败不影响收发,下一轮前台同步继续尝试。
        }
    }

    private suspend fun loadLatest() {
        try {
            val r = withContext(Dispatchers.IO) { client.spaceMessages(limit = 50) }
            messages.clear()
            messages.addAll(r.messages)
            cursor = maxOf(r.latest, messages.maxOfOrNull { it.seq } ?: 0L)
            loaded = true
            render()
            reportRead()
        } catch (e: Exception) {
            if (!loaded) render()
            toast("读取消息失败：${e.message}")
        }
    }

    private suspend fun pull() {
        if (!loaded || sending || pulling) return
        pulling = true
        try {
            val r = withContext(Dispatchers.IO) { client.spaceMessages(after = cursor, limit = 50) }
            if (r.messages.isNotEmpty()) {
                merge(r.messages)
                cursor = maxOf(cursor, r.latest, r.messages.maxOf { it.seq })
                render()
            } else if (r.latest > cursor) {
                cursor = r.latest
            }
            reportRead()
        } catch (_: Exception) {
            // 网络暂时不可用:保留当前列表,下一轮轮询/推送继续补。
        } finally {
            pulling = false
        }
    }

    private fun merge(incoming: List<SpaceMessage>) {
        if (incoming.isEmpty()) return
        val map = messages.associateBy { it.seq }.toMutableMap()
        incoming.forEach { map[it.seq] = it }
        messages.clear()
        messages.addAll(map.values.sortedBy { it.seq })
    }

    private fun sendText() {
        val text = input.text?.toString()?.trim().orEmpty()
        if (text.isEmpty() || sending) return
        val replyTo = replyTarget?.seq ?: 0L
        val replyPreview = currentReplyPreview()
        val clientId = UUID.randomUUID().toString()
        sending = true
        sendBtn.isEnabled = false
        lifecycleScope.launch {
            try {
                val m = withContext(Dispatchers.IO) {
                    client.spaceSend(text, clientId = clientId, replyTo = replyTo)
                }
                input.setText("")
                clearReply()
                merge(listOf(m))
                cursor = maxOf(cursor, m.seq)
                render()
                reportRead()
            } catch (e: Exception) {
                // 保留失败条目,点击可用同一 clientId 重试(服务端幂等)。
                pending.add(PendingSend(text, clientId, replyTo, replyPreview))
                input.setText("")
                clearReply()
                render()
                toast("发送失败，已保留在列表，可点击重试")
            } finally {
                sending = false
                sendBtn.isEnabled = true
            }
        }
    }

    private suspend fun uploadOne(uri: Uri) {
        val prepared = try {
            prepare(uri)
        } catch (e: Exception) {
            toast("读取文件失败：${e.message}")
            return
        }
        val text = input.text?.toString()?.trim().orEmpty()
        val replyTo = replyTarget?.seq ?: 0L
        val replyPreview = currentReplyPreview()
        val clientId = UUID.randomUUID().toString()
        showProgress(prepared.name, 0f)
        var att: SpaceAttachment? = null
        try {
            val uploaded = withContext(Dispatchers.IO) {
                client.spaceUpload(
                    streamFactory = prepared.open,
                    size = prepared.size,
                    name = prepared.name,
                    mime = prepared.mime,
                    onProgress = { sent ->
                        val ratio = if (prepared.size > 0) sent.toFloat() / prepared.size else 1f
                        runOnUiThread { showProgress(prepared.name, ratio) }
                    },
                )
            }
            att = uploaded
            val m = withContext(Dispatchers.IO) {
                client.spaceSend(text, listOf(uploaded.id), clientId, replyTo)
            }
            input.setText("")
            clearReply()
            merge(listOf(m))
            cursor = maxOf(cursor, m.seq)
            render()
            reportRead()
        } catch (e: Exception) {
            pending.add(
                PendingSend(
                    text = text,
                    clientId = clientId,
                    replyTo = replyTo,
                    replyPreview = replyPreview,
                    attachment = att,
                    sourceUri = if (att == null) uri else null,
                    mime = prepared.mime,
                    name = prepared.name,
                ),
            )
            input.setText("")
            clearReply()
            render()
            toast("发送失败，已保留在列表，可点击重试")
        } finally {
            prepared.cleanup()
            hideProgress()
        }
    }

    /** 重试发送失败条目:附件已上传时直接重发,否则按原 URI 重新上传。 */
    private fun retryPending(p: PendingSend) {
        if (sending) return
        sending = true
        sendBtn.isEnabled = false
        lifecycleScope.launch {
            try {
                var att = p.attachment
                if (att == null && p.sourceUri != null) {
                    val prepared = prepare(p.sourceUri)
                    showProgress(prepared.name, 0f)
                    try {
                        att = withContext(Dispatchers.IO) {
                            client.spaceUpload(
                                streamFactory = prepared.open,
                                size = prepared.size,
                                name = prepared.name,
                                mime = p.mime.ifBlank { prepared.mime },
                                onProgress = { sent ->
                                    val ratio = if (prepared.size > 0) sent.toFloat() / prepared.size else 1f
                                    runOnUiThread { showProgress(prepared.name, ratio) }
                                },
                            )
                        }
                        p.attachment = att
                    } finally {
                        prepared.cleanup()
                    }
                }
                val ids = listOfNotNull(att?.id?.takeIf { it.isNotBlank() })
                val m = withContext(Dispatchers.IO) {
                    client.spaceSend(p.text, ids, p.clientId, p.replyTo)
                }
                pending.remove(p)
                merge(listOf(m))
                cursor = maxOf(cursor, m.seq)
                render()
                reportRead()
            } catch (e: Exception) {
                render()
                toast("重试失败：${e.message}")
            } finally {
                hideProgress()
                sending = false
                sendBtn.isEnabled = true
            }
        }
    }

    private class Prepared(
        val name: String,
        val size: Long,
        val mime: String,
        val open: () -> InputStream,
        val cleanup: () -> Unit,
    )

    /** SAF 的 SIZE 可能拿不到:此时先落到缓存文件,保证分块上传有明确总长度。 */
    private fun prepare(uri: Uri): Prepared {
        val name = queryName(uri)
        val mime = contentResolver.getType(uri) ?: "application/octet-stream"
        val known = querySize(uri)
        if (known != null) {
            return Prepared(name, known, mime, {
                contentResolver.openInputStream(uri) ?: throw IOException("无法读取文件")
            }, {})
        }
        val tmp = java.io.File(cacheDir, "space-${System.currentTimeMillis()}-${name.replace('/', '_')}")
        contentResolver.openInputStream(uri)?.use { input ->
            tmp.outputStream().use { out -> input.copyTo(out) }
        } ?: throw IOException("无法读取文件")
        return Prepared(name, tmp.length(), mime, { tmp.inputStream() }, { tmp.delete() })
    }

    private fun queryName(uri: Uri): String {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (i >= 0 && !c.isNull(i)) {
                    val n = c.getString(i).trim()
                    if (n.isNotEmpty()) return n
                }
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "附件"
    }

    private fun querySize(uri: Uri): Long? {
        contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val i = c.getColumnIndex(OpenableColumns.SIZE)
                if (i >= 0 && !c.isNull(i)) return c.getLong(i).coerceAtLeast(0)
            }
        }
        contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
            if (afd.length >= 0) return afd.length
        }
        return null
    }

    // ---- 渲染 ----

    private fun render() {
        box.removeAllViews()
        rowViews.clear()
        if (searchMode) {
            renderSearchResults()
            return
        }
        if (messages.isEmpty() && pending.isEmpty()) {
            box.addView(
                ScreenUi.emptyState(
                    this,
                    "还没有消息",
                    "在下方输入文字，或点左侧按钮选择文件；同一账号的电脑打开对话空间即可看到。",
                ),
            )
            return
        }
        messages.forEach { m ->
            val row = messageRow(m)
            rowViews[m.seq] = row
            box.addView(row)
        }
        pending.forEach { box.addView(pendingRow(it)) }
        scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun renderSearchResults() {
        if (searchResults.isEmpty()) {
            box.addView(
                ScreenUi.emptyState(this, "没有匹配的消息", "换个关键词试试，可搜索消息正文与附件名。"),
            )
            return
        }
        box.addView(
            ScreenUi.text(this, "找到 ${searchResults.size} 条消息", R.dimen.text_caption, R.attr.lTextDim)
                .apply { setPadding(dp(4), 0, dp(4), dp(8)) },
        )
        searchResults.forEach { box.addView(searchResultRow(it)) }
    }

    /** 搜索结果行:发送者 + 时间 + 命中摘要(命中词主色高亮)。 */
    private fun searchResultRow(m: SpaceMessage): View {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.bg_sheet_row)
            foreground = getDrawable(R.drawable.bg_ripple)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = dp(8) }
            setOnClickListener { locateMessage(m) }
        }
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        head.addView(
            ScreenUi.text(this, senderName(m), R.dimen.text_caption, R.attr.lPrimary, maxLines = 1, ellipsize = true),
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        head.addView(
            ScreenUi.text(this, sourceText(m), R.dimen.text_caption, R.attr.lTextDim, maxLines = 1, ellipsize = true)
                .apply { setPadding(dp(8), 0, 0, 0) },
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        head.addView(
            ScreenUi.text(this, fmtTime(m.created), R.dimen.text_caption, R.attr.lTextDim),
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        card.addView(head)

        val summary = spaceSearchSnippet(summaryOf(m), searchQuery)
        val sp = SpannableString(summary)
        highlight(sp, searchQuery)
        card.addView(
            ScreenUi.text(this, summary, R.dimen.text_sm, R.attr.lText, maxLines = 2, ellipsize = true)
                .apply {
                    text = sp
                    setPadding(0, dp(4), 0, 0)
                },
        )
        return card
    }

    private fun highlight(sp: SpannableString, keyword: String) {
        if (keyword.isBlank()) return
        val lower = sp.toString().lowercase(Locale.getDefault())
        val needle = keyword.lowercase(Locale.getDefault())
        val color = ThemeColors.color(this, R.attr.lPrimary)
        var i = lower.indexOf(needle)
        while (i >= 0) {
            sp.setSpan(ForegroundColorSpan(color), i, i + needle.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            i = lower.indexOf(needle, i + needle.length)
        }
    }

    /** 消息展示摘要:正文优先,纯附件消息列出附件名。 */
    private fun summaryOf(m: SpaceMessage): String =
        m.text.ifBlank { m.attachments.joinToString("、") { it.name } }

    /** 引用条与气泡里的发送者展示名。 */
    private fun senderName(m: SpaceMessage): String =
        m.sender.ifBlank { if (isMine(m)) "我" else m.deviceName.ifBlank { "对方" } }

    /** 用当前输入区引用目标生成「回复 某某：摘要」快照。 */
    private fun currentReplyPreview(): String {
        val m = replyTarget ?: return ""
        return "回复 ${senderName(m)}：${spaceReplySnippet(summaryOf(m), 40)}"
    }

    private fun startReply(m: SpaceMessage) {
        replyTarget = m
        replyLabel.text = currentReplyPreview()
        replyBar.visibility = View.VISIBLE
        input.requestFocus()
    }

    private fun clearReply() {
        replyTarget = null
        replyBar.visibility = View.GONE
        replyLabel.text = ""
    }

    /** 点击搜索结果:退出搜索并把目标消息滚到可见处(不在当前页时按 before 补一页)。 */
    private fun locateMessage(m: SpaceMessage) {
        exitSearch()
        lifecycleScope.launch {
            if (messages.none { it.seq == m.seq }) {
                try {
                    val r = withContext(Dispatchers.IO) {
                        client.spaceMessages(before = m.seq + 1, limit = 50)
                    }
                    merge(r.messages)
                    cursor = maxOf(cursor, r.latest, r.messages.maxOfOrNull { it.seq } ?: 0L)
                } catch (_: Exception) {
                    // 定位失败就停在当前列表,不打扰用户。
                }
            }
            render()
            revealMessage(m.seq)
        }
    }

    /** 点击引用块:滚动到原消息,原消息不在当前页时补一页。 */
    private fun scrollToSeq(seq: Long) {
        if (seq <= 0) return
        if (rowViews[seq] != null) {
            revealMessage(seq)
            return
        }
        lifecycleScope.launch {
            try {
                val r = withContext(Dispatchers.IO) { client.spaceMessages(before = seq + 1, limit = 50) }
                merge(r.messages)
                cursor = maxOf(cursor, r.latest, r.messages.maxOfOrNull { it.seq } ?: 0L)
                render()
                revealMessage(seq)
            } catch (_: Exception) {
                toast("找不到原消息")
            }
        }
    }

    private fun revealMessage(seq: Long) {
        val v = rowViews[seq] ?: return
        scroll.post { scroll.smoothScrollTo(0, (v.top - dp(12)).coerceAtLeast(0)) }
    }

    /** 是否本机发出的消息:两端同为同一账号,只能按发送端设备 ID 区分。 */
    private fun isMine(m: SpaceMessage): Boolean =
        m.deviceId.isNotBlank() && m.deviceId == Prefs.deviceId()

    private fun sourceText(m: SpaceMessage): String {
        val platform = m.platform.ifBlank { "其他" }
        return if (m.deviceName.isBlank()) platform else "$platform · ${m.deviceName}"
    }

    private fun messageRow(m: SpaceMessage): View {
        val mine = isMine(m)
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = if (mine) Gravity.END else Gravity.START
            setPadding(if (mine) dp(56) else 0, 0, if (mine) 0 else dp(56), 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = dp(12) }
        }
        val fgAttr = if (mine) R.attr.lOnPrimary else R.attr.lText
        val bubble = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bubbleBackground(mine)
            setPadding(dp(13), dp(9), dp(13), dp(9))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        if (m.replyTo > 0) bubble.addView(replyQuoteView(m))
        if (m.text.isNotBlank()) {
            bubble.addView(
                ScreenUi.text(this, m.text, R.dimen.text_md, fgAttr).apply {
                    setLineSpacing(0f, 1.15f)
                },
            )
        }
        m.attachments.forEach { a ->
            bubble.addView(attachmentView(a, fgAttr))
        }
        wrap.addView(bubble)
        wrap.setOnLongClickListener { showMessageActions(m); true }

        val meta = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(4), 0, 0)
        }
        meta.addView(sourceChip(m, mine))
        meta.addView(
            ScreenUi.text(this, fmtTime(m.created), R.dimen.text_caption, R.attr.lTextDim).apply {
                setPadding(dp(6), 0, 0, 0)
            },
        )
        meta.addView(
            ImageView(this).apply {
                setImageResource(R.drawable.ic_trash_bin)
                imageTintList = ThemeColors.csl(this@SpaceActivity, R.attr.lTextDim)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "删除消息"
                setPadding(dp(4), dp(4), dp(4), dp(4))
                setOnClickListener { confirmDelete(m) }
            },
            LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginStart = dp(4) },
        )
        wrap.addView(meta)
        return wrap
    }

    /** 气泡内引用块:展示回复目标快照,点击尽量滚到原消息。 */
    private fun replyQuoteView(m: SpaceMessage): View {
        val mine = isMine(m)
        val originalMine = messages.firstOrNull { it.seq == m.replyTo }?.let { isMine(it) }
        val label = spaceReplySenderLabel(m.replySender, originalMine)
        val snippet = m.replyText.ifBlank { "[附件]" }
        val tint = ThemeColors.color(this, if (mine) R.attr.lOnPrimary else R.attr.lPrimary)
        return ScreenUi.text(
            this,
            "回复 $label：$snippet",
            R.dimen.text_caption,
            if (mine) R.attr.lOnPrimary else R.attr.lText,
            maxLines = 2,
            ellipsize = true,
        ).apply {
            setPadding(dp(8), dp(4), dp(8), dp(4))
            background = GradientDrawable().apply {
                cornerRadius = dp(8).toFloat()
                setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(tint, if (mine) 40 else 28))
            }
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = dp(4) }
            setOnClickListener { scrollToSeq(m.replyTo) }
        }
    }

    /** 发送失败的本地条目:右侧中性气泡 + 「点击重试」。 */
    private fun pendingRow(p: PendingSend): View {
        val wrap = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.END
            setPadding(dp(56), 0, 0, 0)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = dp(12) }
            setOnClickListener { retryPending(p) }
        }
        val bubble = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bubbleBackground(false)
            setPadding(dp(13), dp(9), dp(13), dp(9))
        }
        if (p.replyPreview.isNotBlank()) {
            bubble.addView(
                ScreenUi.text(this, p.replyPreview, R.dimen.text_caption, R.attr.lTextDim, maxLines = 2, ellipsize = true),
            )
        }
        if (p.text.isNotBlank()) {
            bubble.addView(
                ScreenUi.text(this, p.text, R.dimen.text_md, R.attr.lText).apply {
                    setLineSpacing(0f, 1.15f)
                },
            )
        }
        val attachmentName = p.attachment?.name ?: p.name
        if (attachmentName.isNotBlank()) {
            bubble.addView(
                ScreenUi.text(this, attachmentName, R.dimen.text_sm, R.attr.lText, maxLines = 1, ellipsize = true),
            )
        }
        wrap.addView(bubble)
        wrap.addView(
            ScreenUi.text(this, "发送失败 · 点击重试", R.dimen.text_caption, R.attr.lDanger).apply {
                setPadding(0, dp(4), 0, 0)
            },
        )
        return wrap
    }

    /** 长按消息:回复 / 复制 / 删除。 */
    private fun showMessageActions(m: SpaceMessage) {
        val sheet = Sheet(this, "消息操作")
        sheet.row(
            0,
            "回复",
            subtitle = spaceReplySnippet(summaryOf(m), 40),
        ) { startReply(m) }
        if (m.text.isNotBlank()) {
            sheet.row(0, "复制文字") { copyText(m) }
        }
        sheet.row(R.drawable.ic_trash_bin, "删除", destructive = true) { confirmDelete(m) }
        sheet.tonal("取消") {}
        sheet.show()
    }

    private fun copyText(m: SpaceMessage) {
        val text = summaryOf(m)
        if (text.isBlank()) return
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        cm.setPrimaryClip(ClipData.newPlainText("消息", text))
        toast("已复制")
    }

    // ---- 搜索 ----

    private fun openSearch() {
        searchBar.visibility = View.VISIBLE
        searchInput.requestFocus()
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
        imm?.showSoftInput(searchInput, android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT)
    }

    /** 退出搜索视图(不触发重绘),供点击结果后定位消息使用。 */
    private fun exitSearch() {
        searchJob?.cancel()
        searchJob = null
        searchBar.visibility = View.GONE
        searchInput.setText("")
        searchMode = false
        searchQuery = ""
        searchResults.clear()
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? android.view.inputmethod.InputMethodManager
        imm?.hideSoftInputFromWindow(searchInput.windowToken, 0)
    }

    private fun closeSearch() {
        exitSearch()
        render()
    }

    /** 输入停顿 300ms 后再查,避免每次按键都打服务端。 */
    private fun scheduleSearch() {
        val keyword = searchInput.text?.toString()?.trim().orEmpty()
        searchJob?.cancel()
        if (keyword.isEmpty()) {
            searchMode = false
            searchQuery = ""
            searchResults.clear()
            render()
            return
        }
        searchJob = lifecycleScope.launch {
            delay(300)
            try {
                val r = withContext(Dispatchers.IO) { client.spaceMessages(limit = 100, q = keyword) }
                if (keyword != searchInput.text?.toString()?.trim()) return@launch
                searchQuery = keyword
                searchResults.clear()
                searchResults.addAll(r.messages)
                searchMode = true
                render()
            } catch (e: Exception) {
                toast("搜索失败：${e.message}")
            }
        }
    }

    /** 来源端标签:PC / Android / iOS + 设备名,一眼看出消息来自哪一端。 */
    private fun sourceChip(m: SpaceMessage, mine: Boolean): TextView {
        val chip = ScreenUi.text(this, sourceText(m), R.dimen.text_caption, R.attr.lTextDim).apply {
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setPadding(dp(8), dp(2), dp(8), dp(2))
        }
        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(9).toFloat()
            val c = ThemeColors.color(this@SpaceActivity, if (mine) R.attr.lPrimary else R.attr.lSurfaceHigh)
            setColor(androidx.core.graphics.ColorUtils.setAlphaComponent(c, if (mine) 34 else 255))
            setStroke(dp(1), ThemeColors.color(this@SpaceActivity, R.attr.lOutline))
        }
        chip.background = bg
        return chip
    }

    private fun attachmentView(a: SpaceAttachment, fgAttr: Int): View {
        return if (a.mime.startsWith("image/")) {
            ImageView(this).apply {
                load(client.spaceAttachmentUrl(a.id)) {
                    crossfade(true)
                }
                scaleType = ImageView.ScaleType.CENTER_CROP
                contentDescription = a.name
                layoutParams = LinearLayout.LayoutParams(dp(210), dp(150)).apply {
                    topMargin = dp(6)
                }
                setOnClickListener { openExternally(a) }
                setOnLongClickListener { showAttachmentActions(a); true }
            }
        } else {
            LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, dp(6), 0, dp(2))
                setOnClickListener {
                    if (isPlayable(a)) playAttachment(a) else showAttachmentActions(a)
                }
                setOnLongClickListener { showAttachmentActions(a); true }
                addView(
                    ImageView(this@SpaceActivity).apply {
                        setImageResource(R.drawable.ic_file)
                        imageTintList = ThemeColors.csl(this@SpaceActivity, fgAttr)
                        scaleType = ImageView.ScaleType.FIT_CENTER
                        contentDescription = ""
                    },
                    LinearLayout.LayoutParams(dp(24), dp(24)),
                )
                addView(
                    ScreenUi.text(
                        this@SpaceActivity,
                        "${a.name}\n${fmtSize(a.size)}",
                        R.dimen.text_sm,
                        fgAttr,
                        maxLines = 2,
                        ellipsize = true,
                    ).apply {
                        setPadding(dp(8), 0, dp(8), 0)
                    },
                    LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
                )
                addView(
                    ImageView(this@SpaceActivity).apply {
                        setImageResource(R.drawable.ic_more)
                        imageTintList = ThemeColors.csl(this@SpaceActivity, fgAttr)
                        scaleType = ImageView.ScaleType.FIT_CENTER
                        contentDescription = "附件操作"
                        setOnClickListener { showAttachmentActions(a) }
                    },
                    LinearLayout.LayoutParams(dp(24), dp(24)),
                )
            }
        }
    }

    /** 本机消息用主题色气泡靠右,对端消息用中性气泡靠左,并保留一个尖角。 */
    private fun bubbleBackground(mine: Boolean): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        val r = dp(16).toFloat()
        val small = dp(5).toFloat()
        cornerRadii = if (mine) {
            floatArrayOf(r, r, r, r, small, small, r, r)
        } else {
            floatArrayOf(r, r, small, small, r, r, r, r)
        }
        if (mine) {
            setColor(ThemeColors.color(this@SpaceActivity, R.attr.lPrimary))
        } else {
            setColor(ThemeColors.color(this@SpaceActivity, R.attr.lSurfaceHigh))
            setStroke(dp(1), ThemeColors.color(this@SpaceActivity, R.attr.lOutline))
        }
    }

    // ---- 附件操作 ----

    /** 视频/音频附件交给站内播放器,避免跳系统浏览器。 */
    private fun isPlayable(a: SpaceAttachment): Boolean =
        a.mime.startsWith("video/") || a.mime.startsWith("audio/")

    private fun playAttachment(a: SpaceAttachment) {
        val url = client.spaceAttachmentUrl(a.id)
        startActivity(Intent(this, PlayerActivity::class.java).apply {
            putExtra(PlayerActivity.EXTRA_URL, url)
            putExtra(PlayerActivity.EXTRA_TITLE, a.name)
            // PlayerActivity 直接把 http(s) 地址当作播放源;同时作为续播键。
            putExtra(PlayerActivity.EXTRA_VPATH, url)
        })
    }

    private fun openExternally(a: SpaceAttachment) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(client.spaceAttachmentUrl(a.id))))
        } catch (_: ActivityNotFoundException) {
            toast("没有可打开该文件的应用")
        }
    }

    private fun showAttachmentActions(a: SpaceAttachment) {
        Sheet(this, a.name, fmtSize(a.size))
            .row(R.drawable.ic_download, "下载到手机") {
                Downloads.enqueue(this, client.spaceAttachmentUrl(a.id, true), a.name, "LinNasPro/对话空间")
                toast("已加入下载列表")
            }
            .row(R.drawable.ic_library, "保存到存储库") { pickLibrary(a) }
            .tonal("取消") {}
            .show()
    }

    private fun pickLibrary(a: SpaceAttachment) {
        lifecycleScope.launch {
            val libs = withContext(Dispatchers.IO) { client.libs() }.filter { !it.readOnly }
            if (libs.isEmpty()) {
                toast("没有可写入的存储库")
                return@launch
            }
            val sheet = Sheet(this@SpaceActivity, "保存到存储库", a.name)
            libs.forEach { lib ->
                sheet.row(R.drawable.ic_library, lib.name, lib.path) {
                    browseDir("/" + lib.id, a)
                }
            }
            sheet.tonal("取消") {}
            sheet.show()
        }
    }

    private fun browseDir(vpath: String, a: SpaceAttachment) {
        lifecycleScope.launch {
            val r = try {
                withContext(Dispatchers.IO) { client.ls(vpath) }
            } catch (e: Exception) {
                toast("读取目录失败：${e.message}")
                return@launch
            }
            val sheet = Sheet(this@SpaceActivity, "选择保存目录", vpath)
            sheet.row(R.drawable.ic_folder_add, "保存到当前目录") { doSave(a, vpath) }
            r.entries.filter { it.isDir }.forEach { e ->
                val child = if (vpath.endsWith("/")) vpath + e.name else "$vpath/${e.name}"
                sheet.row(R.drawable.ic_folder, e.name) { browseDir(child, a) }
            }
            if (vpath.count { it == '/' } > 1) {
                val parent = vpath.substringBeforeLast('/')
                sheet.row(R.drawable.ic_back, "返回上级") { browseDir(parent.ifBlank { "/" }, a) }
            }
            sheet.tonal("取消") {}
            sheet.show()
        }
    }

    private fun doSave(a: SpaceAttachment, vpath: String) {
        lifecycleScope.launch {
            try {
                val name = withContext(Dispatchers.IO) { client.spaceSaveAttachment(a.id, vpath) }
                toast("已保存为 $name")
            } catch (e: Exception) {
                toast("保存失败：${e.message}")
            }
        }
    }

    private fun showManage() {
        lifecycleScope.launch {
            try {
                val status = withContext(Dispatchers.IO) { client.spaceStatus() }
                val retention = if (status.retentionDays > 0) "${status.retentionDays} 天" else "不自动删除"
                val summary = "${status.messageCount} 条消息\n" +
                    "附件 ${fmtSize(status.attachmentBytes)} / ${fmtSize(status.quotaBytes)}\n" +
                    "单文件上限 ${fmtSize(status.maxFileBytes)} · 保留期 $retention"
                val sheet = Sheet(this@SpaceActivity, "对话空间管理", summary)
                // 通知开关从设置页移到这里:只影响本机后台提醒,与空间数据无关。
                val notifyRow = LinearLayout(this@SpaceActivity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, dp(6), 0, dp(6))
                }
                val notifyCol = LinearLayout(this@SpaceActivity).apply { orientation = LinearLayout.VERTICAL }
                notifyCol.addView(ScreenUi.text(this@SpaceActivity, "后台新消息通知", R.dimen.text_md, R.attr.lText))
                notifyCol.addView(
                    ScreenUi.text(this@SpaceActivity, "每 15 分钟检查一次新消息", R.dimen.text_caption, R.attr.lTextDim)
                        .apply { setPadding(0, dp(2), 0, 0) },
                )
                notifyRow.addView(
                    notifyCol,
                    LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
                )
                val notifySwitch = MaterialSwitch(this@SpaceActivity).apply {
                    isChecked = SpaceNotifyConfig.enabled(this@SpaceActivity)
                }
                notifySwitch.setOnCheckedChangeListener { _, checked ->
                    SpaceNotifyConfig.setEnabled(this@SpaceActivity, checked)
                    if (checked) {
                        SpaceNotifyPermission.requestIfNeeded(this@SpaceActivity)
                        SpaceNotifyScheduler.schedule(this@SpaceActivity)
                    } else {
                        SpaceNotifyScheduler.cancel(this@SpaceActivity)
                    }
                    toast(if (checked) "已开启对话空间通知" else "已关闭对话空间通知")
                }
                notifyRow.addView(notifySwitch)
                sheet.customArea().addView(notifyRow)
                if (ServerConfig.sessionRole != "viewer") {
                    sheet.danger("清空当前账号对话") { confirmCleanup() }
                }
                sheet.tonal("关闭") {}.show()
            } catch (e: Exception) {
                toast("读取空间占用失败：${e.message}")
            }
        }
    }

    private fun confirmCleanup() {
        Sheet(this, "永久清空对话？", "当前账号的全部消息和附件都会删除，不进入回收站，其他账号不受影响。")
            .danger("永久删除") {
                lifecycleScope.launch {
                    sending = true
                    try {
                        val result = withContext(Dispatchers.IO) { client.spaceCleanup(true) }
                        messages.clear()
                        pending.clear()
                        clearReply()
                        cursor = 0L
                        reportedSeq = 0L
                        loaded = true
                        render()
                        toast("已删除 ${result.deletedMessages} 条消息，释放 ${fmtSize(result.freedBytes)}")
                    } catch (e: Exception) {
                        toast("清理失败：${e.message}")
                    } finally {
                        sending = false
                    }
                }
            }
            .tonal("取消") {}
            .show()
    }

    private fun confirmDelete(m: SpaceMessage) {
        Sheet(this, "删除这条消息？", "附件会一并删除，其他设备也会同步消失。")
            .danger("删除") {
                lifecycleScope.launch {
                    try {
                        withContext(Dispatchers.IO) { client.spaceDelete(m.seq) }
                        messages.removeAll { it.seq == m.seq }
                        if (replyTarget?.seq == m.seq) clearReply()
                        render()
                    } catch (e: Exception) {
                        toast("删除失败：${e.message}")
                    }
                }
            }
            .tonal("取消") {}
            .show()
    }

    // ---- 小工具 ----

    private fun showProgress(name: String, ratio: Float) {
        progressRow.visibility = View.VISIBLE
        progressText.text = "正在上传 $name"
        progressBar.progress = (ratio.coerceIn(0f, 1f) * 1000).toInt()
    }

    private fun hideProgress() {
        progressRow.visibility = View.GONE
        progressBar.progress = 0
        progressText.text = ""
    }

    private fun fmtSize(n: Long): String {
        if (n < 1024) return "$n B"
        val kb = n / 1024.0
        if (kb < 1024) return String.format(Locale.getDefault(), "%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024) return String.format(Locale.getDefault(), "%.1f MB", mb)
        return String.format(Locale.getDefault(), "%.2f GB", mb / 1024.0)
    }

    private fun fmtTime(sec: Long): String =
        SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(sec * 1000))

    private fun dp(v: Int): Int = ScreenUi.dp(this, v)

    private fun toast(msg: String) {
        android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).show()
    }
}
