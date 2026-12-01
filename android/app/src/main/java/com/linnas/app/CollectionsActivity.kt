package com.linnas.app

import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.load
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * M27 合集页:按账号保存的「媒体收藏集」列表与详情。
 *
 * - 无 EXTRA_ID:合集列表(卡片网格,长按可重命名/删除,右上「新建」)。
 * - 有 EXTRA_ID:合集详情(类型切换 视频/图片/音乐 + 播放全部 + 媒体网格 + 管理条目)。
 *
 * 数据走服务端 /api/collections,按账号隔离、多设备同步;合集解析媒体时绕过
 * MediaHide(合集是显式选择)。
 */
class CollectionsActivity : AppCompatActivity() {

    private val client = LinNasClient()

    /** null = 列表模式;非空 = 该合集详情。 */
    private var currentId: String? = null
    private var currentType = "video"
    private var collections: List<Collection> = emptyList()
    private var mediaList: List<Entry> = emptyList()
    private var currentCollection: Collection? = null

    private lateinit var titleView: TextView
    private lateinit var actionView: TextView
    private lateinit var contentFrame: FrameLayout

    companion object {
        const val EXTRA_ID = "collection_id"
        fun start(ctx: Context, id: String? = null) {
            ctx.startActivity(Intent(ctx, CollectionsActivity::class.java).apply {
                if (!id.isNullOrBlank()) putExtra(EXTRA_ID, id)
            })
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        currentId = intent.getStringExtra(EXTRA_ID)?.takeIf { it.isNotBlank() }
        buildRoot()
        if (currentId != null) loadDetail() else loadList()
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun toast(msg: String) = android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).show()

    private fun buildRoot() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ThemeColors.color(this@CollectionsActivity, R.attr.lInk))
        }
        // 顶栏
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(56)
            setPadding(dp(8), dp(4), dp(8), dp(4))
        }
        bar.addView(
            ScreenUi.headerTextButton(this, "返回") { onBackPressedDispatcher.onBackPressed() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT),
        )
        titleView = ScreenUi.text(this, "合集", R.dimen.text_lg, R.attr.lText, bold = true,
            maxLines = 1, ellipsize = true).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(4), 0, dp(4), 0)
        }
        bar.addView(titleView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        actionView = ScreenUi.headerTextButton(this, "") { onHeaderAction() }
        bar.addView(actionView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(
            View(this).apply { setBackgroundResource(R.drawable.bg_divider) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { setMargins(dp(16), 0, dp(16), 0) },
        )
        contentFrame = FrameLayout(this)
        root.addView(contentFrame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)

        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (currentId != null) {
                    currentId = null
                    loadList()
                } else {
                    finish()
                }
            }
        })
    }

    private fun onHeaderAction() {
        if (currentId == null) showCreateSheet() else showManageEntries()
    }

    // ---------- 列表 ----------

    private fun loadList() {
        titleView.text = "合集"
        actionView.text = "新建"
        contentFrame.removeAllViews()
        contentFrame.addView(loadingView())
        lifecycleScope.launch {
            val cols = withContext(Dispatchers.IO) {
                runCatching { client.collectionsList() }.getOrDefault(emptyList())
            }
            withContext(Dispatchers.Main) {
                collections = cols
                contentFrame.removeAllViews()
                if (cols.isEmpty()) {
                    contentFrame.addView(ScreenUi.emptyState(this@CollectionsActivity, "还没有合集",
                        "在文件里选视频/图片/音乐,长按或点更多 →「加入合集」,就能在这整集连续观看"))
                } else {
                    contentFrame.addView(buildListGrid(cols))
                }
            }
        }
    }

    private fun buildListGrid(cols: List<Collection>): View {
        val rv = RecyclerView(this).apply {
            layoutManager = GridLayoutManager(this@CollectionsActivity, 2)
            clipToPadding = false
            setPadding(dp(12), dp(8), dp(12), dp(24))
        }
        rv.adapter = CollectionCardAdapter(cols)
        return rv
    }

    private inner class CollectionCardAdapter(private val cols: List<Collection>) :
        RecyclerView.Adapter<CollectionCardAdapter.VH>() {

        inner class VH(val card: LinearLayout, val cover: ImageView, val name: TextView, val meta: TextView) :
            RecyclerView.ViewHolder(card)

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
            val card = LinearLayout(parent.context).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundResource(R.drawable.bg_card)
                setPadding(dp(8), dp(8), dp(8), dp(10))
                layoutParams = ViewGroup.MarginLayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    setMargins(dp(6), dp(6), dp(6), dp(6))
                }
            }
            val cover = ImageView(parent.context).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundResource(R.drawable.bg_card)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(110))
            }
            val name = TextView(parent.context).apply {
                setTextColor(ThemeColors.color(parent.context, R.attr.lText))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                setTypeface(null, Typeface.BOLD)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
                setPadding(0, dp(6), 0, 0)
            }
            val meta = TextView(parent.context).apply {
                setTextColor(ThemeColors.color(parent.context, R.attr.lTextDim))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.END
            }
            card.addView(cover)
            card.addView(name)
            card.addView(meta)
            return VH(card, cover, name, meta)
        }

        override fun onBindViewHolder(h: VH, position: Int) {
            val c = cols[position]
            h.name.text = c.name
            h.meta.text = "${c.entries.size} 项 · 更新于 ${fmtTs(c.updatedAt)}"
            val first = c.entries.firstOrNull { !it.isDir }?.vpath
            if (first != null) {
                h.cover.scaleType = ImageView.ScaleType.CENTER_CROP
                h.cover.load(client.thumbUrl(first)) {
                    crossfade(true)
                    error(R.drawable.ic_folder)
                    placeholder(R.drawable.ic_folder)
                }
                h.cover.imageTintList = null
            } else {
                h.cover.scaleType = ImageView.ScaleType.CENTER
                h.cover.setImageResource(R.drawable.ic_folder)
                h.cover.imageTintList = ThemeColors.csl(this@CollectionsActivity, R.attr.lPrimary)
            }
            h.card.setOnClickListener { openDetail(c.id) }
            h.card.setOnLongClickListener { showCollectionActions(c); true }
        }

        override fun getItemCount() = cols.size
    }

    private fun openDetail(id: String) {
        currentId = id
        loadDetail()
    }

    private fun showCollectionActions(c: Collection) {
        val sheet = Sheet(this, c.name, "${c.entries.size} 项")
        sheet.row(R.drawable.ic_folder_add, "重命名") { showRenameSheet(c) }
        sheet.row(R.drawable.ic_trash_bin, "删除合集", destructive = true) { confirmDelete(c) }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun showCreateSheet() {
        val sheet = Sheet(this, "新建合集")
        sheet.input("合集名称")
        sheet.onEnter { doCreate(sheet) }
        sheet.primary("创建") { doCreate(sheet) }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun doCreate(sheet: Sheet) {
        val name = sheet.value()
        if (name.isBlank()) { sheet.inputView()?.error = "请输入名称"; return }
        sheet.dismiss()
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) { runCatching { client.collectionCreate(name) }.getOrNull() }
            withContext(Dispatchers.Main) {
                if (ok != null) { toast("已创建「$name」"); loadList() } else toast("创建失败")
            }
        }
    }

    private fun showRenameSheet(c: Collection) {
        val sheet = Sheet(this, "重命名合集", c.name)
        sheet.input("合集名称", initial = c.name)
        sheet.onEnter { doRename(sheet, c) }
        sheet.primary("保存") { doRename(sheet, c) }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun doRename(sheet: Sheet, c: Collection) {
        val name = sheet.value()
        if (name.isBlank()) { sheet.inputView()?.error = "请输入名称"; return }
        sheet.dismiss()
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { client.collectionRename(c.id, name) }.isSuccess
            }
            withContext(Dispatchers.Main) {
                toast(if (ok) "已重命名" else "重命名失败")
                loadList()
            }
        }
    }

    private fun confirmDelete(c: Collection) {
        val sheet = Sheet(this, "删除「${c.name}」?", "仅删除合集本身,不会删除源文件")
        sheet.danger("删除") {
            sheet.dismiss()
            lifecycleScope.launch {
                val ok = withContext(Dispatchers.IO) { runCatching { client.collectionDelete(c.id) }.isSuccess }
                withContext(Dispatchers.Main) {
                    toast(if (ok) "已删除" else "删除失败")
                    loadList()
                }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    // ---------- 详情 ----------

    private fun loadDetail() {
        val id = currentId ?: return
        actionView.text = "管理"
        contentFrame.removeAllViews()
        contentFrame.addView(loadingView())
        lifecycleScope.launch {
            val cols = withContext(Dispatchers.IO) { runCatching { client.collectionsList() }.getOrDefault(emptyList()) }
            val col = cols.firstOrNull { it.id == id }
            val media = if (col != null) withContext(Dispatchers.IO) {
                runCatching { client.collectionMedia(id, currentType, 0, 500) }.getOrDefault(emptyList())
            } else emptyList()
            withContext(Dispatchers.Main) {
                if (col == null) { toast("合集不存在"); currentId = null; loadList(); return@withContext }
                currentCollection = col
                mediaList = media
                titleView.text = col.name
                contentFrame.removeAllViews()
                contentFrame.addView(buildDetail(col, media))
            }
        }
    }

    private fun buildDetail(col: Collection, media: List<Entry>): View {
        val wrap = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        // 类型切换 + 播放全部
        val head = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(6))
        }
        head.addView(buildTypeBar(), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val playAll = ScreenUi.headerTextButton(this, "播放全部") { playAll() }
        head.addView(playAll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        wrap.addView(head)

        val count = TextView(this).apply {
            text = "共 ${media.size} 个${typeLabel(currentType)}"
            setTextColor(ThemeColors.color(this@CollectionsActivity, R.attr.lTextDim))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setPadding(dp(14), 0, dp(14), dp(4))
        }
        wrap.addView(count)

        if (media.isEmpty()) {
            wrap.addView(ScreenUi.emptyState(this, "暂无${typeLabel(currentType)}",
                "在文件里把${typeLabel(currentType)}加入这个合集,或切换其它类型看看"))
        } else {
            val rv = RecyclerView(this).apply {
                layoutManager = GridLayoutManager(this@CollectionsActivity, 2)
                clipToPadding = false
                setPadding(dp(8), dp(4), dp(8), dp(24))
            }
            val adapter = MediaGridAdapter({ vp -> client.thumbUrl(vp) }, ::openEntry)
            rv.adapter = adapter
            adapter.submit(media)
            wrap.addView(rv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        return wrap
    }

    private fun buildTypeBar(): View {
        val track = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(12).toFloat()
                setColor(ThemeColors.color(this@CollectionsActivity, R.attr.lSurfaceHigh))
            }
            setPadding(dp(4), dp(4), dp(4), dp(4))
        }
        val options = listOf("视频" to "video", "图片" to "image", "音乐" to "audio")
        val cells = mutableListOf<TextView>()
        fun paint() {
            cells.forEachIndexed { i, tv ->
                val on = options[i].second == currentType
                tv.background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    cornerRadius = dp(10).toFloat()
                    if (on) setColor(ThemeColors.color(this@CollectionsActivity, R.attr.lPrimary))
                }
                tv.setTextColor(ThemeColors.color(this@CollectionsActivity, if (on) R.attr.lOnPrimary else R.attr.lTextDim))
                tv.setTypeface(null, if (on) Typeface.BOLD else Typeface.NORMAL)
            }
        }
        options.forEachIndexed { i, (label, key) ->
            val tv = TextView(this).apply {
                text = label
                gravity = Gravity.CENTER
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
                setPadding(dp(4), 0, dp(4), 0)
                layoutParams = LinearLayout.LayoutParams(0, dp(34), 1f).apply {
                    if (i > 0) marginStart = dp(4)
                }
                setOnClickListener {
                    if (currentType != key) { currentType = key; loadDetail() }
                }
            }
            cells.add(tv)
            track.addView(tv)
        }
        paint()
        return track
    }

    private fun showManageEntries() {
        val col = currentCollection ?: return
        val sheet = Sheet(this, "${col.name} · 条目", "${col.entries.size} 项")
        if (col.entries.isEmpty()) {
            sheet.text("合集还是空的。到文件里选条目,点更多 →「加入合集」即可添加。")
        } else {
            col.entries.forEach { e ->
                sheet.row(
                    if (e.isDir) R.drawable.ic_folder else R.drawable.ic_file,
                    e.name,
                    if (e.isDir) "文件夹" else "文件",
                    dismissOnClick = false,
                ) { confirmRemoveEntry(col, e) }
            }
        }
        sheet.tonal("完成") { sheet.dismiss() }
        sheet.show()
    }

    private fun confirmRemoveEntry(col: Collection, e: CollectionEntry) {
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { client.collectionRemoveEntries(col.id, listOf(e.vpath)) }.isSuccess
            }
            withContext(Dispatchers.Main) {
                toast(if (ok) "已移除「${e.name}」" else "移除失败")
                if (ok) loadDetail()
            }
        }
    }

    // ---------- 播放 ----------

    private fun openEntry(e: Entry) {
        val vp = e.vpath ?: return
        val ext = e.name.substringAfterLast('.', "").lowercase()
        val transcode = setOf("avi", "rmvb", "rm", "flv", "wmv", "mpg", "mpeg", "vob", "asf", "ogv")
        val (pl, idx) = buildPlaylist(vp)
        when {
            ext in transcode -> startPlayer(client.streamUrl(vp), e.name, vp, null, pl, idx)
            ext in FileListAdapter.IMAGE -> {
                val imgs = mediaList.filter {
                    !it.isDir && it.name.substringAfterLast('.', "").lowercase() in FileListAdapter.IMAGE
                }.ifEmpty { listOf(e) }
                val vpaths = ArrayList<String>()
                val names = ArrayList<String>()
                val urls = ArrayList<String>()
                var start = 0
                imgs.forEachIndexed { i, en ->
                    val ivp = en.vpath ?: ""
                    vpaths.add(ivp); names.add(en.name); urls.add(client.rawUrl(ivp))
                    if (ivp == vp) start = i
                }
                ImageActivity.start(this, vpaths, names, urls, start)
            }
            else -> lifecycleScope.launch {
                val local = OfflineStore.localFile(this@CollectionsActivity, vp)
                val sub = withContext(Dispatchers.IO) { findSubtitle(vp) }
                val url = local?.let { "file://" + it.absolutePath } ?: client.rawUrl(vp)
                startPlayer(url, e.name, vp, sub, pl, idx)
            }
        }
    }

    private fun findSubtitle(vpath: String): String? {
        val tracks = try { client.subtitles(vpath) } catch (_: Exception) { return null }
        if (tracks.isEmpty()) return null
        val pick = tracks.firstOrNull { it.lang.startsWith("zh") } ?: tracks.first()
        return client.absoluteUrl(pick.url)
    }

    private fun playAll() {
        val first = mediaList.firstOrNull { e ->
            val x = e.name.substringAfterLast('.', "").lowercase()
            x in FileListAdapter.VIDEO || x in FileListAdapter.AUDIO
        }
        if (first == null) { toast("当前类型没有可播放文件"); return }
        openEntry(first)
    }

    private fun buildPlaylist(currentVp: String): Pair<String, Int> {
        val playable = mediaList.filter { e ->
            val x = e.name.substringAfterLast('.', "").lowercase()
            x in FileListAdapter.VIDEO || x in FileListAdapter.AUDIO
        }
        val vps = playable.map { it.vpath ?: "" }
        val idx = vps.indexOf(currentVp)
        if (idx < 0 || playable.size < 2) return "[]" to -1
        val arr = StringBuilder("[")
        for (i in playable.indices) {
            if (i > 0) arr.append(',')
            arr.append("{\"name\":\"").append(jsonEscape(playable[i].name))
                .append("\",\"vpath\":\"").append(jsonEscape(vps[i])).append("\"}")
        }
        arr.append(']')
        return arr.toString() to idx
    }

    private fun jsonEscape(s: String) = s.replace("\\", "\\\\").replace("\"", "\\\"")

    private fun startPlayer(url: String, title: String, vpath: String, subtitle: String?,
                            playlist: String, playIndex: Int) {
        startActivity(Intent(this, PlayerActivity::class.java).apply {
            putExtra(PlayerActivity.EXTRA_URL, url)
            putExtra(PlayerActivity.EXTRA_TITLE, title)
            putExtra(PlayerActivity.EXTRA_VPATH, vpath)
            subtitle?.let { putExtra(PlayerActivity.EXTRA_SUB, it) }
            putExtra(PlayerActivity.EXTRA_PLAYLIST, playlist)
            putExtra(PlayerActivity.EXTRA_PLAY_INDEX, playIndex)
        })
    }

    // ---------- 杂项 ----------

    private fun loadingView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(0, dp(40), 0, 0)
        addView(ScreenUi.text(this@CollectionsActivity, "加载中…", R.dimen.text_sm, R.attr.lTextDim).apply {
            gravity = Gravity.CENTER
        })
    }

    private fun typeLabel(t: String) = when (t) {
        "image" -> "图片"
        "audio" -> "音乐"
        else -> "视频"
    }

    private fun fmtTs(ms: Long): String {
        if (ms <= 0) return "-"
        val now = System.currentTimeMillis()
        val d = java.util.Date(ms)
        val fmt = if (now - ms < 7L * 86400_000) "MM-dd HH:mm" else "yyyy-MM-dd"
        return java.text.SimpleDateFormat(fmt, java.util.Locale.getDefault()).format(d)
    }
}
