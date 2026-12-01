package com.linnas.app

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.*
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.button.MaterialButtonToggleGroup
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.google.android.material.textfield.TextInputEditText
import com.journeyapps.barcodescanner.ScanContract
import com.linnas.app.backup.BackupConfig
import com.linnas.app.backup.PhotoBackupScheduler
import com.linnas.app.upload.UploadService
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {

    internal val client = LinNasClient()

    /** 扫电脑上的配对二维码,免手输地址。*/
    internal val scanLauncher = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (contents.isNullOrBlank()) return@registerForActivityResult
        val s = Discovery.parsePair(contents)
        if (s == null) {
            toast("二维码内容无法识别")
            return@registerForActivityResult
        }
        ServerConfig.baseUrl = s.baseUrl
        toast("已连接 ${s.ip}:${s.port}")
        connectAndLoad()
    }

    internal lateinit var fileAdapter: FileListAdapter
    internal lateinit var batchBar: View
    internal lateinit var batchCount: TextView
    internal var selecting = false
    internal val selectedVps = linkedSetOf<String>()
    internal lateinit var mediaAdapter: MediaGridAdapter
    internal lateinit var mediaFolderAdapter: MediaFolderAdapter
    internal var mediaMode = "flat"          // flat=全部平铺 / folder=文件夹浏览
    internal var mediaFolderPath = ""        // 文件夹模式当前目录
    internal val mediaFolderStack = mutableListOf<String>()
    internal var mediaFolderEntries: List<Entry> = emptyList()  // 文件夹模式的数据源(当前类型的全部媒体)

    internal var libs: List<Library> = emptyList()
    internal var curPath: String = ""                    // "" = 存储库根
    internal val crumbs = mutableListOf<Pair<String, String>>() // label -> vpath
    internal var allRows: List<ListRow> = emptyList()
    internal var currentTab = R.id.tab_files
    internal var serverVersion = ""
    internal var mediaType = "video"
    internal var mediaAll: List<Entry> = emptyList()   // P2:媒体页当前列表(播放列表来源)

    // 视图
    internal lateinit var connDot: View
    internal lateinit var connText: TextView
    internal lateinit var crumbsBar: LinearLayout
    private lateinit var fileList: RecyclerView
    private lateinit var fileGrid: RecyclerView
    internal lateinit var filesEmpty: View
    private lateinit var diskInfo: TextView
    internal lateinit var gridAdapter: FileGridAdapter
    internal var disksList: List<DiskInfo> = emptyList()
    private var viewMode = "list"
    internal var sortKey = "name"
    internal var sortAsc = true
    // v1.8.0 文件列表筛选(类型/大小/时间)
    internal var typeFilter = "all"   // all/dir/video/image/audio/archive/other
    internal var sizeFilter = "all"   // all/lt10m/b10_100m/b100m_1g/gt1g
    internal var timeFilter = "all"   // all/today/7d/30d
    private var globalSearch = false
    private var searchSeq = 0
    internal lateinit var downloadList: LinearLayout
    internal lateinit var downloadEmpty: View
    internal lateinit var searchInput: TextInputEditText
    private lateinit var mediaGrid: RecyclerView
    internal lateinit var mediaEmpty: View
    internal lateinit var mediaPath: TextView
    internal lateinit var swBackup: MaterialSwitch
    internal lateinit var swWifi: MaterialSwitch
    internal lateinit var etBackupDir: TextInputEditText
    internal lateinit var backupStatus: TextView
    internal lateinit var transferList: LinearLayout
    internal lateinit var transferEmpty: View
    internal lateinit var setServer: TextView
    internal lateinit var setServerAddr: TextView
    internal lateinit var setToken: TextView
    internal lateinit var setServerVersion: TextView
    internal lateinit var setAppVersion: TextView
    internal lateinit var setDownloadDir: TextView
    // 设置页「对话空间」入口角标视图(由 setupSettings 初始化);用可空避开跨文件 backing field 限制。
    internal var spaceBadge: TextView? = null

    private val handler = Handler(Looper.getMainLooper())
    // 对话空间未读角标节流:距上次成功拉取至少 10 秒才再刷。
    private var lastSpaceStatusAt = -10000L
    private var spaceStatusRunning = false
    // v1.8.1 传输页:复用行视图(此前每秒重建整页 → 进度条反复从 0 动画,看起来在闪烁)
    internal val uploadViews = mutableMapOf<String, View>()
    internal val offlineViews = mutableMapOf<String, View>()
    internal val downloadViews = mutableMapOf<String, View>()
    internal val uploadSpeeds = mutableMapOf<String, SpeedMeter>()

    private val poller = object : Runnable {
        override fun run() {
            if (currentTab == R.id.tab_transfers) refreshTransfers()
            // 对话空间未读角标:每 10 秒刷新一次(设置页入口)。
            if (SystemClock.elapsedRealtime() - lastSpaceStatusAt >= 10000) refreshSpaceUnread()
            handler.postDelayed(this, 1000)
        }
    }

    /** 前台每 10 秒刷新设置页对话空间入口角标;旧服务端或离线时静默保留现状。 */
    private fun refreshSpaceUnread() {
        if (ServerConfig.baseUrl.isBlank() || spaceStatusRunning) return
        lastSpaceStatusAt = SystemClock.elapsedRealtime()
        spaceStatusRunning = true
        lifecycleScope.launch {
            try {
                val status = withContext(Dispatchers.IO) { client.spaceStatus() }
                setSpaceUnread(status.unread)
            } catch (_: Exception) {
                // 未读只是辅助提示,不能影响文件与设置主页。
            } finally {
                spaceStatusRunning = false
            }
        }
    }

    private val pickFile = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@registerForActivityResult
        if (curPath.isEmpty()) { toast("先进入一个存储库"); return@registerForActivityResult }
        for (u in uris) enqueueUpload(u)
    }

    internal val permLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { }

    /** v1.8.0:用户用系统文件夹选择器挑一个可见的下载目录(SAF),长期保存权限。 */
    private val downloadTreeLauncher =
        registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
            if (uri == null) return@registerForActivityResult
            try {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                contentResolver.takePersistableUriPermission(uri, flags)
                UiPrefs.setDownloadTree(this, uri.toString())
                val name = queryTreeName(uri)
                UiPrefs.setDownloadTreeName(this, name)
                setDownloadDir.text = name
                toast("下载将保存到「$name」")
            } catch (e: Exception) {
                toast("无法使用该文件夹:${e.message ?: "权限被拒绝"}")
            }
        }

    internal val loginLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == RESULT_OK) {
            // 登录成功,继续加载主流程
            connectAndLoad(silent = true)
        } else {
            // 跳过登录:用访问口令继续,口令无效时由各请求报错提示
            loadAfterAuth()
        }
    }

    internal fun canWrite(): Boolean = ServerConfig.sessionRole != "viewer"

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        // 首次启动引导：尚未完成引导则先进入引导页。
        if (!Prefs.onboarded()) {
            startActivity(Intent(this, OnboardingActivity::class.java))
            finish()
            return
        }
        lifecycleScope.launch {
            try {
                OfflineDownloader.recoverInterrupted(this@MainActivity)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                toast("检查离线下载状态失败:${e.message ?: "未知错误"}")
            }
        }
        setContentView(R.layout.activity_main)
        viewMode = UiPrefs.viewMode(this)
        sortKey = UiPrefs.sortKey(this)
        sortAsc = UiPrefs.sortAsc(this)

        connDot = findViewById(R.id.connDot)
        connText = findViewById(R.id.connText)
        crumbsBar = findViewById(R.id.crumbs)
        fileList = findViewById(R.id.fileList)
        fileGrid = findViewById(R.id.fileGrid)
        diskInfo = findViewById(R.id.diskInfo)
        downloadList = findViewById(R.id.downloadList)
        downloadEmpty = findViewById(R.id.downloadEmpty)
        filesEmpty = findViewById(R.id.filesEmpty)
        searchInput = findViewById(R.id.searchInput)
        mediaGrid = findViewById(R.id.mediaGrid)
        mediaEmpty = findViewById(R.id.mediaEmpty)
        swBackup = findViewById(R.id.swBackup)
        swWifi = findViewById(R.id.swWifi)
        etBackupDir = findViewById(R.id.etBackupDir)
        backupStatus = findViewById(R.id.backupStatus)
        transferList = findViewById(R.id.transferList)
        transferEmpty = findViewById(R.id.transferEmpty)
        setServer = findViewById(R.id.setServer)
        setServerAddr = findViewById(R.id.setServerAddr)
        setToken = findViewById(R.id.setToken)
        setServerVersion = findViewById(R.id.setServerVersion)
        setAppVersion = findViewById(R.id.setAppVersion)
        setDownloadDir = findViewById(R.id.setDownloadDir)

        fileAdapter = FileListAdapter(
            { vp -> client.thumbUrl(vp) },
            ::onRowOpen,
            ::onRowMore,
            resumeLabelFor = { vpath ->
                val min = PlaybackStore.remainingMin(this, vpath)
                if (min > 0) "继续观看 · 还剩约 $min 分钟" else null
            },
            hiddenFor = { e -> isMediaHidden(vpathOf(e)) },
            selectingFor = { selecting },
            selectedFor = { row -> row is ListRow.FileRow && vpathOf(row.e) in selectedVps },
            onLongPress = { row, _ -> startSelection(row) },
        )
        fileList.layoutManager = LinearLayoutManager(this)
        fileList.adapter = fileAdapter

        gridAdapter = FileGridAdapter(
            { vp -> client.thumbUrl(vp) }, ::onRowOpen, ::onRowMore,
            hiddenFor = { e -> isMediaHidden(vpathOf(e)) },
            selectingFor = { selecting },
            selectedFor = { row -> row is ListRow.FileRow && vpathOf(row.e) in selectedVps },
            onLongPress = { row, _ -> startSelection(row) },
        )
        fileGrid.layoutManager = GridLayoutManager(this, 2)
        fileGrid.adapter = gridAdapter

        batchBar = findViewById(R.id.batchBar)
        batchCount = findViewById(R.id.batchCount)
        findViewById<View>(R.id.btnBatchCancel).setOnClickListener { exitSelection() }
        findViewById<View>(R.id.btnBatchAll).setOnClickListener {
            selectedVps.clear()
            selectedVps.addAll(allRows.filterIsInstance<ListRow.FileRow>().map { vpathOf(it.e) })
            renderSelection()
        }
        findViewById<View>(R.id.btnBatchMore).setOnClickListener {
            val picked = selectedEntries()
            if (picked.isEmpty()) toast("请先选择文件") else showBatchActions(picked)
        }

        mediaAdapter = MediaGridAdapter({ vp -> client.thumbUrl(vp) }, ::onMediaOpen)
        mediaFolderAdapter = MediaFolderAdapter(
            { vp -> client.thumbUrl(vp) },
            ::onMediaOpenFolder,
            ::onMediaOpen,
        )
        val mediaGlm = GridLayoutManager(this, 2)
        mediaGlm.spanSizeLookup = object : GridLayoutManager.SpanSizeLookup() {
            override fun getSpanSize(position: Int) =
                if (mediaAdapter.isHeader(position)) 2 else 1
        }
        mediaGrid.layoutManager = mediaGlm
        mediaGrid.adapter = mediaAdapter
        mediaPath = findViewById(R.id.mediaPath)
        findViewById<MaterialButtonToggleGroup>(R.id.mediaModeToggle)
            .addOnButtonCheckedListener { _, id, checked ->
                if (!checked) return@addOnButtonCheckedListener
                mediaMode = if (id == R.id.btnModeFolder) "folder" else "flat"
                if (mediaMode == "flat") {
                    mediaFolderStack.clear()
                    mediaFolderPath = ""
                    mediaPath.visibility = View.GONE
                    mediaGrid.layoutManager = mediaGlm
                    mediaGrid.adapter = mediaAdapter
                    loadMedia(mediaType)
                } else {
                    mediaPath.visibility = View.VISIBLE
                    mediaGrid.layoutManager = LinearLayoutManager(this)
                    mediaGrid.adapter = mediaFolderAdapter
                    if (mediaFolderEntries.isEmpty()) loadMedia(mediaType) else renderMediaFolder()
                }
            }

        findViewById<View>(R.id.btnRefresh).setOnClickListener { connectAndLoad(silent = true) }
        findViewById<View>(R.id.btnMenu).setOnClickListener { showTopMenu(it) }
        findViewById<View>(R.id.fabUpload).setOnClickListener {
            if (curPath.isEmpty()) toast("先进入一个存储库") else pickFile.launch(arrayOf("*/*"))
        }

        (findViewById<MaterialButtonToggleGroup>(R.id.mediaToggle)).addOnButtonCheckedListener { _, id, checked ->
            if (!checked) return@addOnButtonCheckedListener
            mediaType = when (id) {
                R.id.btnTypeImage -> "image"
                R.id.btnTypeAudio -> "audio"
                else -> "video"
            }
            // 切成图片/音乐/视频后目录树完全不同,留在旧目录会显示空白,
            // 所以类型切换时回到文件夹模式的根目录(平铺模式本来就无路径)。
            mediaFolderStack.clear()
            mediaFolderPath = ""
            loadMedia(mediaType)
        }

        searchInput.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) = onSearchChanged()
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })

        setupBottomNav()
        setupBackup()
        setupSettings()
        setupSortView()
        setupTheme()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { handleBack() }
        })

        findViewById<View>(R.id.btnClearFinished).setOnClickListener {
            UploadService.clearFinished()
            refreshTransfers()
        }

        if (ServerConfig.baseUrl.isBlank()) {
            showDiscoveryDialog()
        } else {
            connectAndLoad(silent = true)
        }
    }

    override fun onResume() {
        super.onResume()
        handler.post(poller)
        // M7:多用户会话闲置超时失效后,回到页面时校验并重新登录
        if (ServerConfig.multiUser && ServerConfig.sessionToken.isNotBlank()) {
            lifecycleScope.launch {
                val me = try { withContext(Dispatchers.IO) { client.authMe() } } catch (_: Exception) { null }
                if (me == null || me.username.isBlank()) {
                    ServerConfig.clearSession()
                    bindSettings()
                    launchLogin()
                } else if (me.username != ServerConfig.sessionUser || me.role != ServerConfig.sessionRole) {
                    ServerConfig.sessionUser = me.username
                    ServerConfig.sessionRole = me.role
                    bindSettings()
                }
            }
        }
    }
    override fun onPause() { super.onPause(); handler.removeCallbacks(poller) }

    // ---------- 收藏 / 最近 / 搜索历史 / 筛选 ----------

    internal fun showFavoritesAndRecents() {
        val favs = FavoritesStore.favorites(this)
        val recents = FavoritesStore.recents(this)
        if (favs.isEmpty() && recents.isEmpty()) { toast("还没有收藏或最近访问"); return }
        val sheet = Sheet(this, "收藏与最近")
        fun open(r: FavoritesStore.Ref) {
            if (r.vpath.isNotBlank()) {
                if (r.isDir) { crumbs.clear(); navigateTo(r.vpath) }
                else openFile(Entry(r.name, false, 0L, 0L, r.vpath))
            }
        }
        if (favs.isNotEmpty()) {
            sheet.section("收藏")
            favs.forEach { r -> sheet.row(R.drawable.ic_file, r.name, onClick = { open(r) }) }
        }
        if (recents.isNotEmpty()) {
            sheet.section("最近访问")
            recents.forEach { r -> sheet.row(R.drawable.ic_history, r.name, onClick = { open(r) }) }
        }
        if (recents.isNotEmpty()) {
            sheet.danger("清空最近") {
                FavoritesStore.clearRecents(this); toast("已清空最近访问")
            }
        }
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    internal fun showSearchHistory() {
        val hist = FavoritesStore.searchHistory(this)
        if (hist.isEmpty()) { toast("暂无搜索历史"); return }
        val sheet = Sheet(this, "搜索历史")
        hist.forEach { q ->
            sheet.row(R.drawable.ic_history, q, onClick = {
                searchInput.setText(q)
                searchInput.setSelection(searchInput.text?.length ?: 0)
            })
        }
        sheet.danger("清空") {
            FavoritesStore.clearSearch(this); toast("已清空搜索历史")
        }
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    internal fun chooseTypeFilter() {
        val keys = arrayOf("all", "dir", "video", "image", "audio", "archive", "other")
        val names = arrayOf("全部", "仅文件夹", "视频", "图片", "音乐", "压缩包", "其他")
        val sheet = Sheet(this, "按类型筛选")
        keys.forEachIndexed { i, k ->
            sheet.row(0, names[i], checked = typeFilter == k, onClick = {
                typeFilter = k; filterFiles()
            })
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    internal fun chooseSizeFilter() {
        val keys = arrayOf("all", "lt10m", "b10_100m", "b100m_1g", "gt1g")
        val names = arrayOf("全部", "小于 10MB", "10–100MB", "100MB–1GB", "大于 1GB")
        val sheet = Sheet(this, "按大小筛选")
        keys.forEachIndexed { i, k ->
            sheet.row(0, names[i], checked = sizeFilter == k, onClick = {
                sizeFilter = k; filterFiles()
            })
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    internal fun chooseTimeFilter() {
        val keys = arrayOf("all", "today", "7d", "30d")
        val names = arrayOf("全部", "今天", "近 7 天", "近 30 天")
        val sheet = Sheet(this, "按时间筛选")
        keys.forEachIndexed { i, k ->
            sheet.row(0, names[i], checked = timeFilter == k, onClick = {
                timeFilter = k; filterFiles()
            })
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    // ---------- v1.8.0 多选 + 批量操作 ----------

    /** 当前目录可选条目(文件与文件夹)。 */
    private fun currentEntries(): List<Entry> =
        allRows.mapNotNull { (it as? ListRow.FileRow)?.e }

    internal fun vpathOf(e: Entry): String = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)

    /** 多选对话框:勾选若干条目后进入批量操作。 */
    internal fun showBatchSelect(preselect: String? = null) {
        if (curPath.isEmpty()) { toast("先进入一个存储库"); return }
        val rows = currentEntries()
        if (rows.isEmpty()) { toast("当前目录没有可选条目"); return }
        val labels = rows.map { e -> (if (e.isDir) "[文件夹] " else "") + e.name }.toTypedArray()
        val checked = BooleanArray(rows.size)
        if (preselect != null) {
            val i = rows.indexOfFirst { vpathOf(it) == preselect }
            if (i >= 0) checked[i] = true
        }
        AlertDialog.Builder(this)
            .setTitle("选择条目(${rows.size})")
            .setMultiChoiceItems(labels, checked) { _, which, isChecked -> checked[which] = isChecked }
            .setPositiveButton("下一步") { _, _ ->
                val picked = rows.filterIndexed { i, _ -> checked[i] }
                if (picked.isEmpty()) toast("未选择任何条目") else showBatchActions(picked)
            }
            .setNeutralButton("全选") { _, _ ->
                for (i in checked.indices) checked[i] = true
                showBatchActions(rows)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun showBatchActions(picked: List<Entry>) {
        val vps = picked.map { vpathOf(it) }
        val sheet = Sheet(this, "已选 ${picked.size} 项")
        sheet.row(R.drawable.ic_download, "打包下载(ZIP)") {
            val base = if (picked.size == 1) picked[0].name.substringBeforeLast('.')
            else (curPath.trimEnd('/').substringAfterLast('/').ifBlank { "linNas" }) + "${picked.size}项"
            val zipName = "$base.zip"
            startDownload(client.zipUrl(vps, zipName), zipName, TransferStore.KIND_ZIP)
        }
        if (canWrite()) {
            sheet.row(R.drawable.ic_trash_bin, "删除", destructive = true) { confirmBatchDelete(picked) }
            sheet.row(R.drawable.ic_folder, "移动到…") { showDirPicker { dest -> batchTransfer(vps, dest, move = true) } }
            sheet.row(R.drawable.ic_folder, "复制到…") { showDirPicker { dest -> batchTransfer(vps, dest, move = false) } }
            // 移入保险箱:只允许文件(文件夹走保险箱内「导入」),且当前库不可只读。
            if (!currentLibReadOnly() && picked.any { !it.isDir }) {
                sheet.row(R.drawable.ic_lock, "移入保险箱") { confirmBatchVault(picked.filter { !it.isDir }) }
            }
        }
        // M27:批量媒体库排除(仅管理员)
        if (ServerConfig.sessionRole == "admin") {
            sheet.row(R.drawable.ic_eye_off, "不在媒体库展示") { batchMediaHide(vps, hidden = true) }
            sheet.row(R.drawable.ic_eye_off, "恢复媒体库展示") { batchMediaHide(vps, hidden = false) }
        }
        sheet.row(R.drawable.ic_download, "加入离线缓存") { batchOffline(picked) }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    /** 批量切换媒体库排除。 */
    private fun batchMediaHide(vps: List<String>, hidden: Boolean) {
        lifecycleScope.launch {
            var ok = 0
            var fail = 0
            for (vp in vps) {
                if (withContext(Dispatchers.IO) { runCatching { client.mediaHide(vp, hidden) }.getOrDefault(false) }) ok++ else fail++
            }
            withContext(Dispatchers.Main) {
                toast("已处理 $ok 项${if (fail > 0) ",失败 $fail 项" else ""}")
                loadDir()
            }
        }
    }

    private fun confirmBatchDelete(picked: List<Entry>) {
        if (!canWrite()) { toast("只读账号无法删除"); return }
        val sheet = Sheet(this, "批量删除 ${picked.size} 项?", "可到回收站找回(若服务端启用了回收站)")
        sheet.danger("删除") {
            sheet.dismiss()
            lifecycleScope.launch {
                var ok = 0
                var fail = 0
                for (e in picked) {
                    try {
                        withContext(Dispatchers.IO) { client.delete(vpathOf(e)) }
                        ok++
                    } catch (_: Exception) {
                        fail++
                    }
                }
                toast("已删除 $ok 项${if (fail > 0) ",失败 $fail 项" else ""}")
                loadDir()
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun batchTransfer(vps: List<String>, dest: String, move: Boolean) {
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (move) client.move(vps, dest) else client.copy(vps, dest)
                }
                toast("已${if (move) "移动" else "复制"} ${vps.size} 项")
                loadDir()
            } catch (e: Exception) {
                toast("批量操作失败:${e.message}")
            }
        }
    }

    private fun batchOffline(picked: List<Entry>) {
        val files = picked.filter { !it.isDir }
        if (files.isEmpty()) { toast("只有文件可以离线缓存"); return }
        lifecycleScope.launch {
            var started = 0
            for (e in files) {
                if (OfflineDownloader.start(this@MainActivity, vpathOf(e), e.name, e.size)) started++
            }
            toast("已加入离线缓存 $started 项")
            selectTab(2)
            refreshTransfers()
        }
    }

    internal fun mkdirDialog() {
        if (curPath.isEmpty()) { toast("先进入一个存储库"); return }
        val sheet = Sheet(this, "新建文件夹", curPath)
        sheet.input("文件夹名称")
        sheet.primary("创建") { doMkdir(sheet) }
        sheet.onEnter { doMkdir(sheet) }
        sheet.show()
    }

    private fun doMkdir(sheet: Sheet) {
        val name = sheet.value()
        if (name.isBlank()) { sheet.inputView(0)?.error = "名称不能为空"; return }
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.mkdir("$curPath/$name") }
                sheet.dismiss()
                loadDir()
            } catch (e: Exception) { toast("失败: ${e.message}") }
        }
    }

    internal fun renameDialog(vp: String, oldName: String) {
        val sheet = Sheet(this, "重命名", "输入新的名称")
        sheet.input("新名称", oldName)
        sheet.primary("确定") { doRename(sheet, vp) }
        sheet.onEnter { doRename(sheet, vp) }
        sheet.show()
    }

    private fun doRename(sheet: Sheet, vp: String) {
        val name = sheet.value()
        if (name.isBlank()) { sheet.inputView(0)?.error = "名称不能为空"; return }
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.rename(vp, name) }
                sheet.dismiss()
                loadDir()
            } catch (e: Exception) { toast("失败: ${e.message}") }
        }
    }

    internal fun deleteConfirm(vp: String, e: Entry) {
        val sheet = Sheet(this, "删除 ${e.name}?", "将移入回收站,可恢复")
        sheet.danger("删除") {
            sheet.dismiss()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.delete(vp) }
                    loadDir(); toast("已删除")
                } catch (ex: Exception) { toast("失败: ${ex.message}") }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }


    /** v1.8.0 下载保存位置:用系统文件夹选择器(SAF)让用户直接选手机里的目录。 */
    internal fun showDownloadDirDialog() {
        val current = UiPrefs.downloadTreeName(this).ifBlank { "未选择(保存到应用私有目录)" }
        val sheet = Sheet(this, "下载保存位置", "当前:$current")
        sheet.text("选择一个手机里可见的文件夹,下载与打包的文件会保存到那里,完成后可在「传输」页直接打开或分享。")
        sheet.primary("选择文件夹") {
            sheet.dismiss()
            downloadTreeLauncher.launch(null)
        }
        sheet.tonal("清除") {
            UiPrefs.setDownloadTree(this, "")
            UiPrefs.setDownloadTreeName(this, "")
            setDownloadDir.text = "下载目录"
            sheet.dismiss()
            toast("已改回应用私有目录(仅本应用可见)")
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    /** 手机端添加存储库:单个 Sheet 内逐级浏览电脑目录 + 明确的下一步。 */
    internal fun showAddLibrary() {
        val sheet = Sheet(this, "添加存储库", "选一个电脑上的目录,添加后手机上即可像云盘一样浏览")
        var cur = ""             // 当前浏览的电脑路径("" = 磁盘列表)
        var seq = 0              // 请求序号:丢弃过期/乱序回调,防连点闪烁
        var nameEdited = false   // 用户是否手动改过名称
        var suppressWatch = false // 程序自动填名时抑制 TextWatcher 误标记

        sheet.section("选择目录")
        val area = sheet.customArea()
        val crumb = TextView(this).apply {
            setTextColor(ThemeColors.textDim(this@MainActivity)); textSize = 12f
            setPadding(dp(4), 0, dp(4), dp(8))
            text = "位置:电脑(选择磁盘)"
        }
        area.addView(crumb)
        val rowsBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        area.addView(rowsBox)

        sheet.section("存储库名称")
        sheet.input("显示名称(留空 = 用目录名)", "")
        val nameEt = sheet.inputView(0)
        nameEt?.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { if (!suppressWatch) nameEdited = true }
        })

        // 父级:盘符根(C:\)回到磁盘列表;其余回到上一级目录
        fun parentOf(p: String): String {
            if (p.isBlank()) return ""
            val t = p.trimEnd('\\', '/')
            if (t.length <= 2) return ""                    // "C:" -> 磁盘列表
            val i = t.lastIndexOf('\\')
            if (i < 0) return ""
            val par = t.substring(0, i)
            return if (par.length == 2 && par[1] == ':') par + "\\" else par  // "C:" -> "C:\"
        }

        // 未手动改名时,自动填成当前目录名(盘符根用「C盘」)
        fun nameAuto() {
            if (nameEdited) return
            var nm = cur.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/')
            if (nm.isBlank()) return
            if (nm.length == 2 && nm[1] == ':') nm = nm.substring(0, 1) + "盘"
            suppressWatch = true
            nameEt?.setText(nm)
            nameEt?.setSelection(nm.length)
            suppressWatch = false
        }

        fun addCurrent() {
            if (cur.isBlank()) { toast("先选择一个目录"); return }
            val nm = sheet.value(0).ifBlank {
                cur.trimEnd('\\', '/').substringAfterLast('\\').substringAfterLast('/').ifBlank { cur }
            }.trim()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.addLibrary(nm, cur) }
                    sheet.dismiss()
                    toast("已添加 $nm")
                    connectAndLoad(silent = true)
                } catch (e: Exception) { toast("添加失败: ${e.message}") }
            }
        }

        // 只在这一层数据变化时整体重建 rowsBox,请求期间先放「加载中…」占位,避免逐行异步 addView 闪烁
        fun reload() {
            val mySeq = ++seq
            val path = cur
            crumb.text = if (path.isEmpty()) "位置:电脑(选择磁盘)" else "位置:$path"
            rowsBox.removeAllViews()
            if (path.isNotEmpty()) {
                rowsBox.addView(ScreenUi.row(this@MainActivity, R.drawable.ic_folder, ".. 返回上一级", onClick = {
                    cur = parentOf(path); nameAuto(); reload()
                }))
            }
            val loading = TextView(this).apply {
                text = "加载中…"; setTextColor(ThemeColors.textDim(this@MainActivity)); textSize = 12f
                setPadding(dp(8), dp(8), dp(8), dp(8))
            }
            rowsBox.addView(loading)
            lifecycleScope.launch {
                val o = try { withContext(Dispatchers.IO) { client.fsDirs(path) } } catch (e: Exception) {
                    if (mySeq == seq && sheet.isShowing()) {
                        rowsBox.removeView(loading)
                        rowsBox.addView(TextView(this@MainActivity).apply {
                            text = if (path.isEmpty()) "读取失败: ${e.message}" else "路径不存在或不可读: ${e.message}"
                            setTextColor(ThemeColors.textDim(this@MainActivity)); textSize = 12f
                            setPadding(dp(8), dp(8), dp(8), dp(8))
                        })
                        if (path.isNotEmpty()) toast("路径不存在或不可读")
                    }
                    return@launch
                }
                if (mySeq != seq || !sheet.isShowing()) return@launch
                rowsBox.removeView(loading)
                if (path.isEmpty()) {
                    val drives = o.optJSONArray("drives")
                    if (drives != null) for (i in 0 until drives.length()) {
                        val el = drives.opt(i)
                        if (el is org.json.JSONObject) {
                            val letter = el.optString("letter").ifBlank { el.optString("name") }
                            val free = el.optLong("freeMB", 0L)
                            rowsBox.addView(ScreenUi.row(this@MainActivity, R.drawable.ic_server,
                                "磁盘 " + letter.trimEnd('\\') + if (free > 0) " · 剩余 " + fmtGB(free) else "",
                                onClick = { cur = letter; nameAuto(); reload() }))
                        } else {
                            val s = drives.optString(i)
                            rowsBox.addView(ScreenUi.row(this@MainActivity, R.drawable.ic_server, "磁盘 $s",
                                onClick = { cur = s; nameAuto(); reload() }))
                        }
                    }
                } else {
                    val dirs = o.optJSONArray("dirs")
                    if (dirs != null) for (i in 0 until dirs.length()) {
                        val d = dirs.optJSONObject(i) ?: continue
                        rowsBox.addView(ScreenUi.row(this@MainActivity, R.drawable.ic_folder,
                            d.optString("name") + "  /",
                            onClick = { cur = d.optString("path"); nameAuto(); reload() }))
                    }
                    rowsBox.addView(ScreenUi.row(this@MainActivity, R.drawable.ic_sheet_check,
                        "✓ 就选这个目录", onClick = { addCurrent() }))
                }
            }
        }

        // 兜底:手动粘贴完整路径,进入后照常逐级浏览/校验(统一走 Sheet,与其余弹层一致)
        sheet.tonal("手动输入路径") {
            val input = Sheet(this, "手动输入路径", "粘贴或输入电脑上的完整路径,不存在时会自动创建")
            input.input("完整路径,如 D:\\电影", cur, InputType.TYPE_CLASS_TEXT)
            fun submit() {
                val p = input.value(0).trim()
                if (p.isBlank()) {
                    input.inputView(0)?.error = "请输入完整路径"
                    return
                }
                if (!p.contains(':') && !p.startsWith("\\\\")) {
                    input.inputView(0)?.error = "请输入绝对路径,如 D:\\电影"
                    return
                }
                lifecycleScope.launch {
                    val ok = try {
                        withContext(Dispatchers.IO) { client.fsMkdir(p) }
                        true
                    } catch (e: Exception) {
                        // 目录已存在等情况交给 addCurrent 兜底;仅提示网络类失败
                        withContext(Dispatchers.Main) { toast("无法连接服务端: ${e.message}") }
                        false
                    }
                    if (!ok) return@launch
                    cur = if (p.endsWith('\\')) p else p + "\\"   // 与 fsDirs 的目录风格一致,便于继续下钻
                    nameAuto()
                    input.dismiss()
                    reload()
                }
            }
            input.onEnter { submit() }
            input.primary("创建并进入") { submit() }
            input.tonal("取消") { input.dismiss() }
            input.show()
        }
        // 在当前位置下新建子文件夹,建完刷新列表即可点选
        sheet.tonal("新建文件夹") {
            val mk = Sheet(this, "新建文件夹", "在当前位置下创建新目录")
            mk.input("文件夹名称,如 电影", "", InputType.TYPE_CLASS_TEXT)
            fun create() {
                val nm = mk.value(0).trim()
                if (nm.isBlank()) { mk.inputView(0)?.error = "请输入名称"; return }
                if (nm.contains('\\') || nm.contains('/') || nm == "." || nm == "..") {
                    mk.inputView(0)?.error = "名称不能包含 \\ / 或为 . .."
                    return
                }
                val base = cur.ifBlank { return.also { toast("先选择一个磁盘或目录") } }
                val sep = if (base.endsWith('\\')) "" else "\\"
                val target = base + sep + nm
                lifecycleScope.launch {
                    try {
                        withContext(Dispatchers.IO) { client.fsMkdir(target) }
                        mk.dismiss()
                        toast("已创建 $nm")
                        reload()
                    } catch (e: Exception) {
                        mk.inputView(0)?.error = "创建失败: ${e.message}"
                    }
                }
            }
            mk.onEnter { create() }
            mk.primary("创建") { create() }
            mk.tonal("取消") { mk.dismiss() }
            mk.show()
        }
        sheet.primary("添加为存储库") { addCurrent() }
        sheet.show()
        reload()
    }

    /** 逐级浏览电脑目录,选中后回调完整路径。 */
    private fun showPcDirPicker(onPick: (String) -> Unit) {
        var current = ""
        val sheet = Sheet(this, "浏览电脑目录", "逐级进入目标目录")
        val list = sheet.customArea()
        fun render() {
            list.removeAllViews()
            list.addView(TextView(this).apply {
                text = "当前: " + current.ifEmpty { "电脑(选择磁盘)" }
                setTextColor(ThemeColors.textDim(this@MainActivity)); textSize = 12f
                setPadding(dp(4), 0, dp(4), dp(8))
            })
            val path = current
            fun addRow(label: String, target: String) {
                list.addView(ScreenUi.row(this, R.drawable.ic_folder, label, onClick = {
                    current = target
                    render()
                }))
            }
            if (path.isNotEmpty()) {
                val parent = if (path.count { it == '\\' } <= 1) "" else path.substringBeforeLast('\\')
                addRow(".. 返回上一级", parent)
            }
            lifecycleScope.launch {
                val o = try { withContext(Dispatchers.IO) { client.fsDirs(path) } } catch (e: Exception) {
                    toast("读取失败: ${e.message}"); return@launch
                }
                if (!sheet.isShowing() || current != path) return@launch
                if (path.isEmpty()) {
                    val drives = o.optJSONArray("drives")
                    if (drives != null) for (i in 0 until drives.length()) {
                        val el = drives.opt(i)
                        if (el is org.json.JSONObject) {
                            val letter = el.optString("letter").ifBlank { el.optString("name") }
                            val free = el.optLong("freeMB", 0L)
                            addRow("磁盘 " + letter.trimEnd('\\') + if (free > 0) " · 剩余 " + fmtGB(free) else "", letter)
                        } else {
                            val s = drives.optString(i)
                            addRow("磁盘 $s", s)
                        }
                    }
                } else {
                    val dirs = o.optJSONArray("dirs")
                    if (dirs != null) for (i in 0 until dirs.length()) {
                        val d = dirs.optJSONObject(i) ?: continue
                        addRow(d.optString("name") + "  /", d.optString("path"))
                    }
                }
            }
        }
        sheet.primary("选择此目录") {
            if (current.isEmpty()) toast("先进入一个目录") else { sheet.dismiss(); onPick(current) }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
        render()
    }

    // ---------- 搜索(当前目录 / 全库) ----------

    private fun onSearchChanged() {
        val q = searchInput.text?.toString()?.trim().orEmpty()
        if (!globalSearch || q.isEmpty()) {
            filterFiles()
            return
        }
        val seq = ++searchSeq
        handler.postDelayed({
            if (seq != searchSeq) return@postDelayed
            lifecycleScope.launch {
                val hits = try { withContext(Dispatchers.IO) { client.search(q, 200) } } catch (_: Exception) { emptyList() }
                if (seq != searchSeq) return@launch
                allRows = hits.map { ListRow.FileRow(it) }
                applyAndSubmit(allRows)
            }
        }, 320)
    }

    // ---------- 移动 / 复制 + 目录选择 ----------

    internal fun transferEntry(vp: String, dest: String, move: Boolean) {
        if (dest == curPath.trimEnd('/')) { toast("已经在这个目录了"); return }
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    if (move) client.move(listOf(vp), dest) else client.copy(listOf(vp), dest)
                }
                toast(if (move) "已移动" else "已复制")
                loadDir()
            } catch (e: Exception) { toast("失败: ${e.message}") }
        }
    }

    internal fun showDirPicker(onPick: (String) -> Unit) {
        var current = if (curPath.isEmpty()) "" else curPath.trimEnd('/')
        val sheet = Sheet(this, "选择目标文件夹", "移动 / 复制到指定目录")
        val list = sheet.customArea()
        fun render() {
            list.removeAllViews()
            list.addView(TextView(this).apply {
                text = "当前: " + current.ifEmpty { "存储库" }
                setTextColor(ThemeColors.textDim(this@MainActivity)); textSize = 12f
                setPadding(dp(4), 0, dp(4), dp(8))
            })
            val path = current
            fun addRow(label: String, target: String, icon: Int) {
                list.addView(ScreenUi.row(this, icon, label, onClick = {
                    current = target
                    render()
                }))
            }
            if (path.isEmpty()) {
                libs.forEach { lib -> addRow(lib.name, "/" + lib.id, R.drawable.ic_library) }
                return
            }
            addRow(".. 上一级", if (path.count { it == '/' } <= 1) "" else path.substringBeforeLast('/'), R.drawable.ic_folder)
            lifecycleScope.launch {
                val entries = try { withContext(Dispatchers.IO) { client.ls(path).entries } } catch (_: Exception) { emptyList() }
                if (!sheet.isShowing() || current != path) return@launch
                entries.filter { it.isDir }.forEach { e ->
                    addRow(e.name + " /", path.trimEnd('/') + "/" + e.name, R.drawable.ic_folder)
                }
            }
        }
        sheet.primary("选择此目录") {
            if (current.isEmpty()) toast("先进入一个库") else { sheet.dismiss(); onPick(current) }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
        render()
    }

    // ---------- 排序 / 视图 / 主题 / 磁盘 ----------

    /** 排序后同时喂给列表与网格适配器,并按 viewMode 切换显示。 */
    internal fun applyAndSubmit(rows: List<ListRow>) {
        val sorted = sortRows(rows)
        fileAdapter.submit(sorted, curPath)
        gridAdapter.submit(sorted, curPath)
        fileList.visibility = if (viewMode == "grid") View.GONE else View.VISIBLE
        fileGrid.visibility = if (viewMode == "grid") View.VISIBLE else View.GONE
        filesEmpty.visibility = if (sorted.isEmpty()) View.VISIBLE else View.GONE
        updateDiskInfo()
    }

    private fun sortRows(rows: List<ListRow>): List<ListRow> {
        val cmp = Comparator<ListRow> { a, b ->
            val aDir = a is ListRow.Lib || (a as? ListRow.FileRow)?.e?.isDir == true
            val bDir = b is ListRow.Lib || (b as? ListRow.FileRow)?.e?.isDir == true
            if (aDir != bDir) return@Comparator if (aDir) -1 else 1
            val an = when (a) { is ListRow.Lib -> a.lib.name; is ListRow.FileRow -> a.e.name }
            val bn = when (b) { is ListRow.Lib -> b.lib.name; is ListRow.FileRow -> b.e.name }
            val base = when (sortKey) {
                "size" -> ((a as? ListRow.FileRow)?.e?.size ?: 0L)
                    .compareTo((b as? ListRow.FileRow)?.e?.size ?: 0L)
                "mtime" -> ((a as? ListRow.FileRow)?.e?.modTime ?: 0L)
                    .compareTo((b as? ListRow.FileRow)?.e?.modTime ?: 0L)
                else -> an.lowercase().compareTo(bn.lowercase())
            }
            if (sortAsc) base else -base
        }
        return rows.sortedWith(cmp)
    }

    private fun setupSortView() {
        val btnSort = findViewById<com.google.android.material.button.MaterialButton>(R.id.btnSort)
        btnSort.text = sortLabelText()
        btnSort.setOnClickListener {
            val popup = PopupMenu(this, btnSort)
            popup.menu.add(0, 1, 0, "按名称").isCheckable = true
            popup.menu.add(0, 2, 1, "按大小").isCheckable = true
            popup.menu.add(0, 3, 2, "按时间").isCheckable = true
            popup.menu.add(0, 4, 3, if (sortAsc) "改为降序" else "改为升序")
            popup.setOnMenuItemClickListener { mi ->
                when (mi.itemId) {
                    1 -> sortKey = "name"
                    2 -> sortKey = "size"
                    3 -> sortKey = "mtime"
                    4 -> sortAsc = !sortAsc
                }
                UiPrefs.setSortKey(this, sortKey)
                UiPrefs.setSortAsc(this, sortAsc)
                btnSort.text = sortLabelText()
                filterFiles()
                true
            }
            popup.show()
        }
        val btnView = findViewById<android.widget.ImageButton>(R.id.btnView)
        btnView.setImageResource(if (viewMode == "grid") R.drawable.ic_list else R.drawable.ic_grid)
        btnView.setOnClickListener {
            viewMode = if (viewMode == "grid") "list" else "grid"
            UiPrefs.setViewMode(this, viewMode)
            btnView.setImageResource(if (viewMode == "grid") R.drawable.ic_list else R.drawable.ic_grid)
            applyAndSubmit(allRows)
        }
        val btnGlobal = findViewById<com.google.android.material.button.MaterialButton>(R.id.btnGlobal)
        btnGlobal.setOnClickListener {
            globalSearch = !globalSearch
            btnGlobal.setTextColor(if (globalSearch) ThemeColors.primary(this) else ThemeColors.textDim(this))
            toast(if (globalSearch) "全库搜索" else "当前目录搜索")
            onSearchChanged()
        }
    }

    /** 主题色块:6 套配色(4 深 + 2 浅),选中项描边加粗。 */
    private fun setupTheme() {
        val grid = findViewById<LinearLayout>(R.id.themeGrid)
        grid.removeAllViews()
        val cur = ThemeStore.index(this)
        val all = ThemeStore.all
        var start = 0
        while (start < all.size) {
            val rowL = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                if (start > 0) setPadding(0, dp(10), 0, 0)
            }
            for (k in start until minOf(start + 3, all.size)) {
                rowL.addView(
                    themeCell(k, all[k], k == cur),
                    LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                )
            }
            grid.addView(
                rowL,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            )
            start += 3
        }
    }

    @SuppressLint("UseCompatLoadingForDrawables")
    private fun themeCell(index: Int, t: ThemeStore.T, selected: Boolean): View {
        val ripple = theme.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground)).let {
            val d = it.getDrawable(0); it.recycle(); d
        }
        val cell = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            isClickable = true
            isFocusable = true
            isSelected = selected
            contentDescription = if (selected) "主题：${t.label}，已选择" else "主题：${t.label}"
            setPadding(dp(4), dp(6), dp(4), dp(6))
            background = ripple
        }
        val base = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(14).toFloat()
            setColor(ContextCompat.getColor(this@MainActivity, t.swatch))
            setStroke(
                dp(if (selected) 2 else 1),
                if (selected) ThemeColors.primary(this@MainActivity)
                else ThemeColors.outline(this@MainActivity)
            )
        }
        val accent = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(14).toFloat()
            setColor(ContextCompat.getColor(this@MainActivity, t.primary))
        }
        val swatch = View(this).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            background = LayerDrawable(arrayOf(base, accent)).apply {
                // 底部主题色条:6 套主题一眼可辨(原来只有近黑的底色)
                setLayerInset(1, dp(10), dp(28), dp(10), dp(8))
            }
        }
        cell.addView(swatch, LinearLayout.LayoutParams(dp(72), dp(46)))
        cell.addView(TextView(this).apply {
            text = t.label
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
            setTextColor(
                if (selected) ThemeColors.primary(this@MainActivity)
                else ThemeColors.textDim(this@MainActivity)
            )
        })
        cell.setOnClickListener {
            if (index != ThemeStore.index(this)) {
                ThemeStore.setIndex(this, index)
                recreate()
            }
        }
        return cell
    }

    internal fun updateDiskInfo() {
        val text = if (curPath.isNotEmpty()) {
            val libId = curPath.trimStart('/').substringBefore('/')
            val d = disksList.firstOrNull { it.id == libId }
            if (d != null) "${d.name} · 剩余 ${fmtGB(d.freeMB)}" else ""
        } else {
            val total = disksList.sumOf { it.freeMB }
            if (disksList.isEmpty()) "" else "共剩余 ${fmtGB(total)}"
        }
        diskInfo.text = text
    }

    private fun fmtGB(mb: Long): String {
        if (mb <= 0) return "0 GB"
        val tb = mb / 1024.0 / 1024.0
        return if (tb >= 1) String.format("%.1f TB", tb) else String.format("%.0f GB", mb / 1024.0)
    }

    // ---------- 小工具 ----------

    /** 统一的「更多」动作面板:改用 Sheet 视觉(拖动条 + 圆角卡片行),替代默认 PopupMenu 的突兀样式。 */
    internal fun showActionSheet(title: String?, actions: List<Pair<String, () -> Unit>>) {
        val sheet = Sheet(this, title ?: "操作")
        for ((label, action) in actions) {
            val destructive = label.startsWith("删除") || label.startsWith("清空") || label.contains("移除")
            sheet.row(0, label, destructive = destructive, onClick = action)
        }
        sheet.show()
    }

    internal fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    internal fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    internal fun roleLabel(role: String) = when (role) {
        "admin" -> "管理员"
        "viewer" -> "只读"
        "user" -> "用户"
        else -> "未登录"
    }
}
