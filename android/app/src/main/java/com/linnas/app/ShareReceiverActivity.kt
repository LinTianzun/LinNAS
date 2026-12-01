package com.linnas.app

import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.text.TextUtils
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.linnas.app.share.ShareFile
import com.linnas.app.share.ShareIntake
import com.linnas.app.share.SharePayload
import com.linnas.app.upload.UploadService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.UUID

/**
 * 系统分享入口:相册 / 文件管理器 / 其他 App 把文件或文字「分享到 LinNas」。
 *
 * 只做「分享进来」,不改动 App 向外分享的行为。窗口保持透明,内容全部在
 * 底部弹层里完成:
 *  - 纯文字 → 直接发到对话空间;
 *  - 文件   → 可发到对话空间(分块上传后合并为一条消息),或加入后台上传队列;
 *  - 未连接 / 未登录 → 提示并跳转登录页,不静默失败。
 */
class ShareReceiverActivity : AppCompatActivity() {

    companion object {
        private const val STATE_DISPATCHED = "share_dispatched"
    }

    private val client = LinNasClient()
    private var dispatched = false
    private var actionChosen = false
    private var progressDialog: AlertDialog? = null
    private var progressBar: ProgressBar? = null
    private var progressLabel: TextView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        // 分享入口只展示浮层,窗口透明,避免先闪一页空白背景。
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))

        // 进程重建时不再重复解析 / 入队:动作一旦派发过就直接结束。
        dispatched = savedInstanceState?.getBoolean(STATE_DISPATCHED) == true
        if (dispatched) {
            finish()
            return
        }

        val payload = parsePayload(intent)
        if (payload.isEmpty) {
            toast("没有可分享的内容")
            finish()
            return
        }
        if (!connected()) {
            promptLogin()
            return
        }
        showTargetPicker(payload)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(STATE_DISPATCHED, dispatched)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        progressDialog?.dismiss()
        progressDialog = null
        progressBar = null
        progressLabel = null
        super.onDestroy()
    }

    /** 多用户模式必须有会话;单用户模式只要求已填服务器地址。 */
    private fun connected(): Boolean =
        ServerConfig.baseUrl.isNotBlank() &&
            (!ServerConfig.multiUser || ServerConfig.sessionToken.isNotBlank())

    private fun promptLogin() {
        AlertDialog.Builder(this)
            .setTitle("请先登录并连接服务器")
            .setMessage("分享到 LinNas 需要先连接服务器并登录账号。")
            .setPositiveButton("打开登录") { _, _ ->
                startActivity(Intent(this, LoginActivity::class.java))
                finish()
            }
            .setNegativeButton("取消") { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    // ---- 目标选择 ----

    private fun showTargetPicker(payload: SharePayload) {
        val subtitle = buildString {
            if (payload.files.isNotEmpty()) {
                append(ShareIntake.summary(payload.files.size, payload.files.map { it.size }))
            }
            if (payload.text.isNotBlank()) {
                if (isNotEmpty()) append(" · ")
                append("文字 ").append(ShareIntake.snippet(payload.text, 30))
            }
        }
        val sheet = Sheet(this, "分享到 LinNas", subtitle)
        if (payload.text.isNotBlank() && payload.files.isNotEmpty()) {
            sheet.text("文字：${ShareIntake.snippet(payload.text, 120)}")
        }
        fun choose(action: () -> Unit) {
            actionChosen = true
            dispatched = true
            sheet.dismiss()
            action()
        }
        if (payload.files.isEmpty()) {
            sheet.row(
                R.drawable.ic_chat,
                "发送到对话空间",
                subtitle = "发到同一账号的对话空间",
            ) { choose { startSpaceSend(payload) } }
        } else {
            sheet.row(
                R.drawable.ic_chat,
                "发送到对话空间",
                subtitle = if (payload.text.isBlank()) "上传文件并合并为一条消息" else "上传文件并附带这段文字",
            ) { choose { startSpaceSend(payload) } }
            sheet.row(
                R.drawable.ic_upload,
                "上传到存储库",
                subtitle = if (payload.text.isBlank()) {
                    "加入后台上传队列（最近使用的目录）"
                } else {
                    "仅上传文件，文字不会保存"
                },
            ) { choose { startStorageUpload(payload.files) } }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.onDismiss {
            if (!actionChosen && !isFinishing) finish()
        }
        sheet.show()
    }

    // ---- 对话空间 ----

    private fun startSpaceSend(payload: SharePayload) {
        if (payload.files.isEmpty()) {
            sendTextOnly(payload.text)
            return
        }
        val files = payload.files
        val dialog = showProgress("发送到对话空间")
        lifecycleScope.launch {
            var inFlight: LinNasClient.UploadControl? = null
            val ids = mutableListOf<String>()
            var completed = 0L
            var knownTotal = 0L
            try {
                files.forEachIndexed { idx, item ->
                    val prepared = withContext(Dispatchers.IO) { prepare(item) }
                    knownTotal += prepared.size
                    updateProgress(
                        "正在上传 ${idx + 1}/${files.size} · ${prepared.name}",
                        completed, 0, knownTotal,
                    )
                    val ctrl = LinNasClient.UploadControl()
                    inFlight = ctrl
                    try {
                        val att = withContext(Dispatchers.IO) {
                            client.spaceUpload(
                                streamFactory = prepared.open,
                                size = prepared.size,
                                name = prepared.name,
                                mime = item.mime,
                                onProgress = { sent ->
                                    runOnUiThread {
                                        updateProgress(
                                            "正在上传 ${idx + 1}/${files.size} · ${prepared.name}",
                                            completed, sent, knownTotal,
                                        )
                                    }
                                },
                                control = ctrl,
                            )
                        }
                        ids += att.id
                        completed += prepared.size
                        inFlight = null
                    } finally {
                        prepared.cleanup()
                    }
                }
                val clientId = UUID.randomUUID().toString()
                withContext(Dispatchers.IO) { client.spaceSend(payload.text, ids, clientId) }
                dismissProgress()
                toast("已发送到对话空间")
                finish()
            } catch (e: Exception) {
                dismissProgress()
                // 正在上传的分块会话可以放弃;已完成但未随消息发送的附件目前
                // 没有单独的删除接口,只能留给服务端按对话空间保留期清理。
                inFlight?.uploadId?.let { id ->
                    withContext(Dispatchers.IO) { runCatching { client.abortUpload(id) } }
                }
                showError("发送失败：${readable(e)}")
            }
        }
    }

    private fun sendTextOnly(text: String) {
        val dialog = showProgress("发送到对话空间")
        lifecycleScope.launch {
            try {
                val clientId = UUID.randomUUID().toString()
                withContext(Dispatchers.IO) { client.spaceSend(text, emptyList(), clientId) }
                dialog.dismiss()
                toast("已发送到对话空间")
                finish()
            } catch (e: Exception) {
                dialog.dismiss()
                showError("发送失败：${readable(e)}")
            }
        }
    }

    /** 未知大小必须先落到缓存才能分块上传;已知大小全程流式读取。 */
    private fun prepare(item: ShareFile): Prepared {
        val uri = Uri.parse(item.uri)
        if (item.size > 0) {
            return Prepared(item.name, item.size, {
                contentResolver.openInputStream(uri) ?: throw IOException("无法读取文件")
            }, {})
        }
        val tmp = File(cacheDir, "share-${System.currentTimeMillis()}-${item.name.replace('/', '_')}")
        try {
            val input = contentResolver.openInputStream(uri) ?: throw IOException("无法读取文件")
            input.use { source -> tmp.outputStream().use { source.copyTo(it) } }
        } catch (e: Exception) {
            tmp.delete()
            throw e
        }
        return Prepared(item.name, tmp.length(), { tmp.inputStream() }, { tmp.delete() })
    }

    private class Prepared(
        val name: String,
        val size: Long,
        val open: () -> InputStream,
        val cleanup: () -> Unit,
    )

    // ---- 存储库上传队列 ----

    private fun startStorageUpload(files: List<ShareFile>) {
        lifecycleScope.launch {
            try {
                val dir = withContext(Dispatchers.IO) { resolveUploadDir() }
                if (dir.isBlank()) {
                    showError("没有可写入的存储库，请检查服务器连接与账号权限")
                    return@launch
                }
                files.forEach { f ->
                    UploadService.startUpload(
                        this@ShareReceiverActivity, Uri.parse(f.uri), f.name, f.size, dir,
                    )
                }
                toast("已加入上传队列")
                finish()
            } catch (e: Exception) {
                showError("加入上传队列失败：${readable(e)}")
            }
        }
    }

    /** 最近访问过的目录优先,否则第一个可写存储库根目录;没有可写库返回 ""。 */
    private fun resolveUploadDir(): String {
        val libs = client.libs().filter { it.enabled && !it.readOnly }
        val recents = FavoritesStore.recents(this).filter { it.isDir }.map { it.vpath }
        return ShareIntake.defaultUploadDir(recents, libs.map { it.id })
    }

    // ---- intent 解析 ----

    @Suppress("DEPRECATION")
    private fun parsePayload(intent: Intent?): SharePayload {
        if (intent == null) return SharePayload("", emptyList())
        val extraText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val clipText = intent.clipData?.let { clip ->
            (0 until clip.itemCount).firstNotNullOfOrNull { i ->
                clip.getItemAt(i)?.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }
            }
        }.orEmpty()
        val text = extraText.ifBlank { clipText }

        val streams = when (val raw = intent.extras?.get(Intent.EXTRA_STREAM)) {
            null -> emptyList()
            is Uri -> listOf(raw.toString())
            is Iterable<*> -> raw.mapNotNull { (it as? Uri)?.toString() }
            is Array<*> -> raw.mapNotNull { (it as? Uri)?.toString() }
            else -> emptyList()
        }
        val clipUris = intent.clipData?.let { clip ->
            (0 until clip.itemCount).mapNotNull { clip.getItemAt(it)?.uri?.toString() }
        }.orEmpty()
        val fallbackMime = intent.type?.trim()?.takeIf { it.isNotEmpty() && it != "*/*" }
        val files = ShareIntake.mergeUris(streams, clipUris).mapNotNull { raw ->
            runCatching {
                val uri = Uri.parse(raw)
                val mime = runCatching { contentResolver.getType(uri) }.getOrNull()
                    ?: fallbackMime ?: "application/octet-stream"
                ShareFile(
                    uri = raw,
                    name = ShareIntake.fallbackName(queryDisplayName(uri), raw),
                    size = querySize(uri),
                    mime = mime,
                )
            }.getOrNull()
        }
        return SharePayload(text, files)
    }

    private fun queryDisplayName(uri: Uri): String? = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (i >= 0 && !c.isNull(i)) c.getString(i) else null
            } else null
        }
    }.getOrNull()

    /** 查询不到时返回 -1(未知),交给上传服务 / 缓存兜底。 */
    private fun querySize(uri: Uri): Long {
        val fromProvider = runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val i = c.getColumnIndex(OpenableColumns.SIZE)
                    if (i >= 0 && !c.isNull(i)) c.getLong(i) else -1L
                } else -1L
            } ?: -1L
        }.getOrDefault(-1L)
        if (fromProvider > 0) return fromProvider
        return runCatching {
            contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                if (afd.length > 0) afd.length else -1L
            } ?: -1L
        }.getOrDefault(-1L)
    }

    // ---- 进度 / 错误 ----

    private fun showProgress(title: String): AlertDialog {
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progress = 0
            isIndeterminate = true
        }
        val label = TextView(this).apply {
            text = "准备中…"
            setTextColor(ThemeColors.color(this@ShareReceiverActivity, R.attr.lTextDim))
            setTextSize(
                TypedValue.COMPLEX_UNIT_SP,
                ScreenUi.sp(this@ShareReceiverActivity, R.dimen.text_sm),
            )
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(12), dp(24), 0)
            addView(label, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            ))
            addView(bar, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(6),
            ).apply { topMargin = dp(12) })
        }
        progressBar = bar
        progressLabel = label
        val dialog = AlertDialog.Builder(this)
            .setTitle(title)
            .setView(box)
            .setCancelable(false)
            .create()
        dialog.setOnDismissListener {
            if (progressDialog === dialog) {
                progressDialog = null
                progressBar = null
                progressLabel = null
            }
        }
        progressDialog = dialog
        dialog.show()
        return dialog
    }

    private fun updateProgress(label: String, base: Long, current: Long, total: Long) {
        progressLabel?.text = label
        val bar = progressBar ?: return
        if (total <= 0) {
            bar.isIndeterminate = true
            return
        }
        bar.isIndeterminate = false
        val done = (base + current).coerceIn(0L, total)
        bar.progress = ((done.toDouble() / total) * 1000).toInt().coerceIn(0, 1000)
    }

    private fun dismissProgress() {
        progressDialog?.dismiss()
        progressDialog = null
    }

    private fun showError(message: String) {
        if (isFinishing || isDestroyed) return
        AlertDialog.Builder(this)
            .setTitle("分享失败")
            .setMessage(message)
            .setPositiveButton("知道了") { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .show()
    }

    private fun readable(e: Exception): String =
        e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName

    private fun dp(v: Int): Int = ScreenUi.dp(this, v)

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
}
