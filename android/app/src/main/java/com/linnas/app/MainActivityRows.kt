package com.linnas.app

import android.content.Intent
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.lifecycle.lifecycleScope
import com.linnas.app.transfer.TransferService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- 行操作 ----------

internal fun MainActivity.onRowOpen(row: ListRow) {
    // 多选模式:单击只切换勾选,不进入目录/打开文件。
    if (selecting) {
        if (row is ListRow.FileRow) toggleSelection(vpathOf(row.e))
        return
    }
    when (row) {
        is ListRow.Lib -> enterLib(row.lib)
        is ListRow.FileRow -> {
            val e = row.e
            val vpNow = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)
            FavoritesStore.touchRecent(this, FavoritesStore.Ref(vpNow, e.name, e.isDir))
            if (e.isDir) {
                val vp = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)
                crumbs.add(e.name to vp)
                curPath = vp
                loadDir()
            } else {
                openFile(e)
            }
        }
    }
}

// ---------- 长按多选 ----------

internal fun MainActivity.startSelection(row: ListRow) {
    val e = (row as? ListRow.FileRow)?.e ?: return
    selecting = true
    selectedVps.clear()
    selectedVps.add(vpathOf(e))
    renderSelection()
}

internal fun MainActivity.toggleSelection(vp: String) {
    if (!selectedVps.remove(vp)) selectedVps.add(vp)
    renderSelection()
}

internal fun MainActivity.exitSelection() {
    if (!selecting && selectedVps.isEmpty()) return
    selecting = false
    selectedVps.clear()
    renderSelection()
}

internal fun MainActivity.renderSelection() {
    batchBar.visibility = if (selecting) View.VISIBLE else View.GONE
    batchCount.text = "已选 ${selectedVps.size} 项"
    fileAdapter.notifyDataSetChanged()
    gridAdapter.notifyDataSetChanged()
    mediaAdapter.notifyDataSetChanged()
    mediaFolderAdapter.notifyDataSetChanged()
}

/** 当前目录中真正被选中的条目(目录切换后自动忽略不存在的)。 */
internal fun MainActivity.selectedEntries(): List<Entry> =
    allRows.filterIsInstance<ListRow.FileRow>().map { it.e }
        .filter { vpathOf(it) in selectedVps }

// ---------- M27 媒体库排除(MediaHide) ----------

/** vp 形如 /libId/rel/path;服务端 MediaHide 存相对库根路径(正斜杠),精确或目录前缀命中。 */
internal fun MainActivity.isMediaHidden(vp: String): Boolean {
    val libId = vp.trimStart('/').substringBefore('/')
    val lib = libs.firstOrNull { it.id == libId } ?: return false
    if (lib.mediaHide.isEmpty()) return false
    val rel = "/" + vp.trimStart('/').substringAfter('/', "")
    return lib.mediaHide.any { h ->
        val hh = if (h.startsWith('/')) h else "/$h"
        hh == rel || rel.startsWith("$hh/")
    }
}

/** 切换单条目的媒体库排除;成功后刷新库配置并重载当前目录以更新徽标。 */
internal fun MainActivity.toggleMediaHide(vp: String, hidden: Boolean) {
    lifecycleScope.launch {
        val ok = withContext(Dispatchers.IO) { runCatching { client.mediaHide(vp, hidden) }.getOrDefault(false) }
        withContext(Dispatchers.Main) {
            if (ok) {
                toast(if (hidden) "已不在媒体库展示" else "已恢复媒体库展示")
                loadDir()
            } else {
                toast("操作失败(需管理员权限)")
            }
        }
    }
}

internal fun MainActivity.onRowMore(row: ListRow, anchor: View) {
    if (row !is ListRow.FileRow) return
    val e = row.e
    val vp = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)
    val ext = e.name.substringAfterLast('.', "").lowercase()
    val playable = !e.isDir && (ext in FileListAdapter.VIDEO || ext in FileListAdapter.AUDIO)
    val offline = OfflineStore.get(this, vp)
    val actions = mutableListOf<Pair<String, () -> Unit>>()
    if (canWrite()) {
        actions += "重命名" to { renameDialog(vp, e.name) }
        actions += "删除" to { deleteConfirm(vp, e) }
        actions += "移动到…" to { showDirPicker { dest -> transferEntry(vp, dest, move = true) } }
        actions += "复制到…" to { showDirPicker { dest -> transferEntry(vp, dest, move = false) } }
        actions += "移入保险箱" to { confirmMoveToVault(vp, e) }
        actions += "分享链接…" to {
            startActivity(Intent(this, SharesActivity::class.java).apply {
                putExtra(SharesActivity.EXTRA_INITIAL_VPATH, vp)
            })
        }
    }
    actions += "详情" to { showInfoDialog(vp, e) }
    // 普通下载(单文件直下)与打包下载(ZIP)并存;目录只能打包下载。
    if (!e.isDir) actions += "下载" to { startDownload(client.rawUrl(vp, true), e.name, TransferStore.KIND_DOWNLOAD) }
    actions += "打包下载(ZIP)" to { downloadZip(vp, e) }
    // 归档解压(ZIP / TAR / TAR.GZ / TGZ / GZ):需要写权限与可写目标目录。
    if (!e.isDir && canWrite() && FileFilters.isExtractableArchive(e.name)) {
        actions += "解压到…" to { showDirPicker { dest -> extractArchive(vp, e, dest) } }
    }
    if (playable) {
        when (offline?.status) {
            OfflineStore.ST_DONE -> actions += "移除离线缓存" to { toggleOffline(vp, e) }
            OfflineStore.ST_DOWNLOADING, OfflineStore.ST_PAUSED ->
                actions += "离线下载中…" to { toggleOffline(vp, e) }
            else -> actions += "缓存到手机" to { toggleOffline(vp, e) }
        }
    }
    val fav = FavoritesStore.isFavorite(this, vp)
    actions += (if (fav) "取消收藏" else "收藏") to {
        val nowFav = FavoritesStore.toggleFavorite(this, FavoritesStore.Ref(vp, e.name, e.isDir))
        toast(if (nowFav) "已收藏" else "已取消收藏")
    }
    showActionSheet(e.name, actions)
}

internal fun MainActivity.downloadZip(vp: String, e: Entry) {
    val base = (if (e.isDir) e.name else e.name.substringBeforeLast('.')).ifBlank { "下载" }
    val zipName = "$base.zip"
    startDownload(client.zipUrl(listOf(vp), zipName), zipName, TransferStore.KIND_ZIP)
}

/** 去掉归档扩展名作为解压子文件夹名,并替换 Windows 非法字符。 */
internal fun MainActivity.archiveFolderName(name: String): String {
    val lower = name.lowercase()
    val cut = when {
        lower.endsWith(".tar.gz") -> name.length - 7
        lower.endsWith(".tgz") || lower.endsWith(".zip") || lower.endsWith(".tar") -> name.length - 4
        lower.endsWith(".gz") -> name.length - 3
        else -> name.length
    }
    val base = name.substring(0, cut)
        .replace(Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]"), "_")
        .trim()
        .trimEnd('.', ' ')
    return base.ifBlank { "解压结果" }.take(100)
}

/** 归档解压到指定目录下的同名子文件夹,后台任务轮询进度。 */
internal fun MainActivity.extractArchive(vp: String, e: Entry, dest: String) {
    val subdir = archiveFolderName(e.name)
    lifecycleScope.launch {
        val id = try {
            withContext(Dispatchers.IO) { client.archiveExtract(vp, dest, subdir) }
        } catch (ex: Exception) {
            toast("解压失败：${ex.message ?: "未知错误"}")
            return@launch
        }
        toast("已开始解压到「$subdir」…")
        var lastReport = 0L
        while (true) {
            kotlinx.coroutines.delay(800)
            val st = try {
                withContext(Dispatchers.IO) { client.archiveExtractStatus(id) }
            } catch (ex: Exception) {
                toast("解压进度查询失败：${ex.message ?: "未知错误"}")
                return@launch
            }
            when (st.state) {
                "running" -> {
                    val now = System.currentTimeMillis()
                    if (now - lastReport >= 5000) {
                        lastReport = now
                        toast("正在解压：${st.done}/${st.total}")
                    }
                }
                "done" -> {
                    toast("解压完成：${st.done} 个文件")
                    loadDir()
                    return@launch
                }
                "canceled" -> {
                    toast("已取消解压")
                    return@launch
                }
                else -> {
                    toast(st.error.ifBlank { "解压失败" })
                    return@launch
                }
            }
        }
    }
}

/** 移入保险箱(移动语义):给出确认后调用,已解锁直接用会话 token,否则先密码解锁。 */
internal fun MainActivity.confirmMoveToVault(vp: String, e: Entry) {
    val sheet = Sheet(this, "移入保险箱", "「${e.name}」将从存储库移入保险箱并加密存储,之后请在保险箱内查看。")
    sheet.primary("移入") {
        sheet.dismiss()
        moveToVault(vp, e)
    }
    sheet.tonal("取消") { sheet.dismiss() }
    sheet.show()
}

internal fun MainActivity.moveToVault(vp: String, e: Entry) {
    val activity = this
    val tok = VaultSession.token()
    if (!tok.isNullOrBlank()) { doVaultImport(tok, vp, e); return }
    lifecycleScope.launch {
        val st = try { withContext(Dispatchers.IO) { client.vaultStatus() } } catch (ex: Exception) {
            toast("连接失败: ${ex.message}"); return@launch
        }
        if (!st.optBoolean("exists")) { toast("服务端尚未创建保险箱,请先进入保险箱创建"); return@launch }
        val pw = Sheet(activity, "解锁保险箱", "输入保险箱密码后把「${e.name}」移入保险箱")
        pw.input("保险箱密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        pw.primary("解锁并移入") {
            val p = pw.inputView(0)?.text?.toString().orEmpty()
            lifecycleScope.launch {
                val t = try { withContext(Dispatchers.IO) { client.vaultUnlock(p) } } catch (ex: Exception) { "" }
                if (t.isBlank()) { pw.inputView(0)?.error = "密码错误"; toast("密码错误"); return@launch }
                VaultSession.unlock(activity, t)
                pw.dismiss()
                doVaultImport(t, vp, e)
            }
        }
        pw.tonal("取消") { pw.dismiss() }
        pw.show()
    }
}

internal fun MainActivity.doVaultImport(tok: String, vp: String, e: Entry) {
    lifecycleScope.launch {
        try {
            withContext(Dispatchers.IO) { client.vaultImport(tok, listOf(vp), "") }
            toast("已移入保险箱:${e.name}")
            loadDir()
        } catch (ex: Exception) { toast("移入失败: ${ex.message}") }
    }
}

// ---------- 批量「移入保险箱」(对齐 LinNasPro: 选目标文件夹 + 异步队列) ----------

/** 当前所在存储库是否只读(根目录不算)。 */
internal fun MainActivity.currentLibReadOnly(): Boolean {
    if (curPath.trimEnd('/').isEmpty()) return false
    val libId = curPath.trimStart('/').substringBefore('/')
    return libs.firstOrNull { it.id == libId }?.readOnly == true
}

internal fun MainActivity.confirmBatchVault(files: List<Entry>) {
    if (files.isEmpty()) return
    startVaultMove(files.map { vpathOf(it) })
}

internal fun MainActivity.startVaultMove(vps: List<String>) {
    if (vps.isEmpty()) return
    withVaultToken { token ->
        showVaultTargetPicker(token) { dest ->
            val sheet = Sheet(
                this, "移入保险箱",
                "将 ${vps.size} 项移动到保险箱 ${dest.ifBlank { "根目录" }} 并加密,原位置文件会被删除。确认继续?",
            )
            sheet.primary("确认移入") {
                sheet.dismiss()
                importToVault(token, vps, dest)
            }
            sheet.tonal("取消") { sheet.dismiss() }
            sheet.show()
        }
    }
}

/** 有 token 就直接用;否则用保存的密码静默解锁;再不行才弹密码框。 */
internal fun MainActivity.withVaultToken(action: (String) -> Unit) {
    val activity = this
    val cur = VaultSession.token()
    if (!cur.isNullOrBlank()) { action(cur); return }
    val saved = BiometricGate.loadSecret(this, vaultPwKey())
    if (!saved.isNullOrBlank()) {
        lifecycleScope.launch {
            val tok = try {
                withContext(Dispatchers.IO) { client.vaultUnlock(saved) }
            } catch (_: Exception) { "" }
            if (tok.isNotBlank()) {
                VaultSession.unlock(activity, tok)
                action(tok)
            } else {
                askVaultPassword(action)
            }
        }
    } else {
        askVaultPassword(action)
    }
}

internal fun MainActivity.vaultPwKey(): String =
    "$KEY_VAULT_PW|${ServerConfig.baseUrl.trimEnd('/')}"

private const val KEY_VAULT_PW = "bio_vault_pw"

internal fun MainActivity.askVaultPassword(action: (String) -> Unit) {
    val activity = this
    val sheet = Sheet(this, "解锁保险箱", "输入保险箱密码后继续")
    sheet.input("保险箱密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.primary("解锁") {
        val pw = sheet.inputView(0)?.text?.toString().orEmpty()
        lifecycleScope.launch {
            val tok = try {
                withContext(Dispatchers.IO) { client.vaultUnlock(pw) }
            } catch (e: Exception) {
                toast("解锁失败: ${e.message}")
                return@launch
            }
            if (tok.isBlank()) { toast("密码不正确"); return@launch }
            VaultSession.unlock(activity, tok)
            if (BiometricGate.isEnabled(activity)) {
                BiometricGate.saveSecret(activity, vaultPwKey(), pw)
            }
            sheet.dismiss()
            action(tok)
        }
    }
    sheet.tonal("取消") { sheet.dismiss() }
    sheet.show()
}

/** 保险箱内目录选择器(只列文件夹),返回相对保险箱根的路径。 */
internal fun MainActivity.showVaultTargetPicker(token: String, onPick: (String) -> Unit) {
    val activity = this
    var current = ""
    val sheet = Sheet(this, "选择保险箱文件夹", "移入后文件会加密保存在这里")
    val area = sheet.customArea()
    val crumb = TextView(this).apply {
        setTextColor(ThemeColors.textDim(activity)); textSize = 12f
    }
    val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val scroll = androidx.core.widget.NestedScrollView(this).apply { addView(box) }
    area.addView(crumb)
    area.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(320)))

    fun row(label: String, onClick: () -> Unit) {
        val tv = TextView(activity).apply {
            text = label
            setTextColor(ThemeColors.text(activity))
            textSize = 14f
            setPadding(dp(8), dp(14), dp(8), dp(14))
            setOnClickListener { onClick() }
        }
        box.addView(tv)
    }
    fun load(path: String) {
        current = path
        crumb.text = "位置: " + path.ifEmpty { "保险箱根目录" }
        box.removeAllViews()
        if (path.isNotEmpty()) {
            row(".. 返回上级") { load(if (path.count { it == '/' } <= 0) "" else path.substringBeforeLast('/')) }
        }
        lifecycleScope.launch {
            val entries = try { withContext(Dispatchers.IO) { client.vaultList(token, path) } } catch (_: Exception) { emptyList() }
            entries.filter { it.isDir }.forEach { e ->
                val child = if (path.isBlank()) e.name else path.trimEnd('/') + "/" + e.name
                row("📁 " + e.name) { load(child) }
            }
        }
    }
    sheet.primary("导入到这里") {
        sheet.dismiss()
        onPick(current)
    }
    sheet.tonal("取消") { sheet.dismiss() }
    load("")
    sheet.show()
}

internal fun MainActivity.importToVault(token: String, vps: List<String>, dest: String) {
    lifecycleScope.launch {
        try {
            val resp = withContext(Dispatchers.IO) { client.vaultImportAsync(token, vps, dest) }
            val taskId = resp.optString("taskId")
            val count = resp.optInt("count", vps.size)
            toast("已加入保险箱导入队列($count 项),后台加密中")
            exitSelection()
            loadDir()
            if (taskId.isNotBlank()) pollVaultTask(token, taskId)
        } catch (e: Exception) {
            toast("移入失败: ${e.message}")
        }
    }
}

/** 轮询后台任务,完成/失败时给一条结果提示(导入/加密在服务端继续,不随页面退出中断)。 */
internal suspend fun MainActivity.pollVaultTask(token: String, taskId: String) {
    while (true) {
        val t = try { withContext(Dispatchers.IO) { client.vaultTask(token, taskId) } } catch (_: Exception) { return }
        val state = t.optString("state")
        if (state == "done" || state == "failed") {
            val fail = t.optJSONArray("errors")?.length() ?: 0
            toast(if (fail > 0) "保险箱导入完成,其中 $fail 项失败" else "保险箱导入完成")
            loadDir()
            return
        }
        kotlinx.coroutines.delay(800)
    }
}

/** v1.8.0 统一入队下载:走 TransferService(可暂停/续传/重试,保存到用户选的目录)。 */
internal fun MainActivity.startDownload(url: String, name: String, kind: String) {
    val item = TransferStore.Item(
        id = java.util.UUID.randomUUID().toString(),
        title = name,
        url = url,
        fileName = name,
        kind = kind,
        treeUri = UiPrefs.downloadTreeUri(this),
    )
    TransferService.enqueue(this, item)
    val dest = UiPrefs.downloadTreeName(this).ifBlank { "应用私有目录" }
    toast("开始下载 $name → $dest")
    selectTab(2)
    refreshTransfers()
}

/** P1:/api/info 详情弹窗(文件夹给递归统计,媒体给 ffprobe 技术信息),改为分组 Sheet。 */
internal fun MainActivity.showInfoDialog(vp: String, e: Entry) {
    val activity = this
    lifecycleScope.launch {
        val info = try {
            withContext(Dispatchers.IO) { client.info(vp) }
        } catch (ex: Exception) {
            toast("读取详情失败:${ex.message}")
            return@launch
        }
        val sheet = Sheet(activity, info.name.ifBlank { e.name }, if (info.isDir) "文件夹详情" else "文件详情")
        sheet.section("文件")
        sheet.keyValue("路径", info.path, mono = true)
        sheet.keyValue("类型", if (info.isDir) "文件夹" else info.kind.ifBlank { info.ext.ifBlank { "文件" } })
        if (!info.isDir) sheet.keyValue("大小", FileListAdapter.fmtSize(info.size))
        sheet.keyValue("修改时间", FileListAdapter.fmtDate(info.modTime))
        if (info.isDir) {
            sheet.keyValue("包含", "${info.files} 个文件 / ${info.dirs} 个文件夹")
            sheet.keyValue("总大小", FileListAdapter.fmtSize(info.totalBytes))
        }
        // 仅当存在媒体技术信息时才显示「媒体」分组,避免给普通文件塞空行
        val hasMedia = (info.width > 0 && info.height > 0) || info.duration > 0 || info.fps > 0 ||
            info.bitRate > 0 || info.videoCodec.isNotBlank() || info.audioCodec.isNotBlank()
        if (hasMedia) {
            sheet.section("媒体")
            if (info.width > 0 && info.height > 0) sheet.keyValue("分辨率", "${info.width}×${info.height}")
            if (info.duration > 0) sheet.keyValue("时长", fmtDuration(info.duration.toLong()))
            if (info.fps > 0) sheet.keyValue("帧率", String.format("%.2f", info.fps) + " fps")
            if (info.bitRate > 0) sheet.keyValue("码率", "${info.bitRate / 1000} kbps")
            if (info.videoCodec.isNotBlank()) sheet.keyValue("视频编码", info.videoCodec)
            if (info.audioCodec.isNotBlank()) sheet.keyValue("音频编码", info.audioCodec)
        }
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }
}

/** P1:离线缓存开关(缓存到手机 / 移除缓存)。 */
internal fun MainActivity.toggleOffline(vp: String, e: Entry) {
    val activity = this
    when (OfflineStore.get(this, vp)?.status) {
        OfflineStore.ST_DONE -> {
            val sheet = Sheet(this, "移除离线缓存", "删除本机缓存的「${e.name}」?服务器上的文件不受影响。")
            sheet.danger("删除") {
                sheet.dismiss()
                // 若之前另存到了下载目录,SAF 副本也一并删除
                OfflineStore.get(this, vp)?.savedUri?.takeIf { it.isNotBlank() }?.let { deleteLocalUri(it) }
                OfflineStore.remove(this, vp)
                toast("已移除离线缓存")
            }
            sheet.tonal("取消") { sheet.dismiss() }
            sheet.show()
        }
        OfflineStore.ST_DOWNLOADING, OfflineStore.ST_PAUSED -> {
            toast("已在离线下载中,可到「传输」页管理")
            selectTab(2)
        }
        else -> {
            lifecycleScope.launch {
                if (OfflineDownloader.start(activity, vp, e.name, e.size)) {
                    toast("开始离线缓存:${e.name}")
                    selectTab(2)
                } else {
                    toast("无法启动离线缓存，请重试")
                }
            }
        }
    }
}

internal fun MainActivity.fmtDuration(sec: Long): String {
    val h = sec / 3600
    val m = (sec % 3600) / 60
    val s = sec % 60
    return if (h > 0) String.format("%d:%02d:%02d", h, m, s) else String.format("%d:%02d", m, s)
}

internal fun MainActivity.openFile(e: Entry) {
    val activity = this
    val vp = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)   // P2:跨库搜索结果带绝对 vpath
    val ext = e.name.substringAfterLast('.', "").lowercase()
    val transcode = setOf("avi", "rmvb", "rm", "flv", "wmv", "mpg", "mpeg", "vob", "asf", "ogv")
    try {
        when {
            ext in FileListAdapter.VIDEO || ext in FileListAdapter.AUDIO -> lifecycleScope.launch {
                // 已离线缓存则直接播本地文件;字幕走服务端 /api/subtitle。
                val local = OfflineStore.localFile(activity, vp)
                val sub = withContext(Dispatchers.IO) { findSubtitle(vp) }
                val url = local?.let { "file://" + it.absolutePath } ?: client.rawUrl(vp)
                val (pl, idx) = playlistFor(vp)
                startPlayer(url, e.name, vp, sub, pl, idx)
            }
            ext in transcode -> {
                val (pl, idx) = playlistFor(vp)
                startPlayer(client.streamUrl(vp), e.name, vp, null, pl, idx)
            }
            ext in FileListAdapter.IMAGE ->
                openImageGallery(vp, allRows.mapNotNull { (it as? ListRow.FileRow)?.e })
            else -> {
                startDownload(client.rawUrl(vp, true), e.name, TransferStore.KIND_DOWNLOAD)
            }
        }
    } catch (_: Exception) {
        toast("没有可用的打开方式")
    }
}

/** 把一组图片交给应用内浏览器(左右滑动切换),currentVp 用于定位起始页。 */
internal fun MainActivity.openImageGallery(currentVp: String, rows: List<Entry>) {
    val imgs = rows.filter {
        !it.isDir && it.name.substringAfterLast('.', "").lowercase() in FileListAdapter.IMAGE
    }
    if (imgs.isEmpty()) { toast("没有可浏览的图片"); return }
    val vpaths = ArrayList<String>()
    val names = ArrayList<String>()
    val urls = ArrayList<String>()
    for (e in imgs) {
        val vp = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)
        vpaths.add(vp)
        names.add(e.name)
        urls.add(client.rawUrl(vp))
    }
    ImageActivity.start(this, vpaths, names, urls, vpaths.indexOf(currentVp).coerceAtLeast(0))
}

/** 浏览已缓存的图片(本地 file://,无网也能看)。 */
internal fun MainActivity.openOfflineGallery(cur: OfflineStore.Item) {
    val items = OfflineStore.all(this).filter {
        it.name.substringAfterLast('.', "").lowercase() in FileListAdapter.IMAGE
    }
    val vpaths = ArrayList<String>()
    val names = ArrayList<String>()
    val urls = ArrayList<String>()
    for (item in items) {
        val f = OfflineStore.localFile(this, item.vpath) ?: continue
        vpaths.add(item.vpath)
        names.add(item.name)
        urls.add("file://" + f.absolutePath)
    }
    if (vpaths.isEmpty()) { toast("没有可浏览的缓存图片"); return }
    ImageActivity.start(this, vpaths, names, urls, vpaths.indexOf(cur.vpath).coerceAtLeast(0))
}

/** P2:从当前浏览上下文(目录列表/全局搜索/媒体页)构建可播放列表,返回 (JSON 数组, 当前下标)。 */
internal fun MainActivity.playlistFor(currentVp: String): Pair<String, Int> {
    val rows: List<Entry> = when {
        currentTab != R.id.tab_media -> allRows.mapNotNull { (it as? ListRow.FileRow)?.e }
        // 文件夹模式:选集只在本目录内(和用户看到的列表一致),不再跨目录串台
        mediaMode == "folder" -> mediaFolderFiles()
        // 全部模式:一个视频/音乐类型下的全部条目
        else -> mediaAll
    }
    val playable = rows.filter { it ->
        val x = it.name.substringAfterLast('.', "").lowercase()
        !it.isDir && (x in FileListAdapter.VIDEO || x in FileListAdapter.AUDIO)
    }
    val vps = playable.map { it.vpath ?: (curPath.trimEnd('/') + "/" + it.name) }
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

internal fun MainActivity.jsonEscape(s: String) = s.replace("\\", "\\\\").replace("\"", "\\\"")

/** P1:用服务端 /api/subtitle 找同目录字幕(优先中文),返回可播放的 VTT 地址。 */
internal fun MainActivity.findSubtitle(vpath: String): String? {
    val tracks = try {
        client.subtitles(vpath)
    } catch (_: Exception) {
        return null
    }
    if (tracks.isEmpty()) return null
    val pick = tracks.firstOrNull { it.lang.startsWith("zh") } ?: tracks.first()
    return client.absoluteUrl(pick.url)
}

internal fun MainActivity.startPlayer(url: String, title: String, vpath: String = "", subtitle: String? = null,
                        playlist: String = "[]", playIndex: Int = -1) {
    startActivity(Intent(this, PlayerActivity::class.java).apply {
        putExtra(PlayerActivity.EXTRA_URL, url)
        putExtra(PlayerActivity.EXTRA_TITLE, title)
        putExtra(PlayerActivity.EXTRA_VPATH, vpath)
        subtitle?.let { putExtra(PlayerActivity.EXTRA_SUB, it) }
        putExtra(PlayerActivity.EXTRA_PLAYLIST, playlist)
        putExtra(PlayerActivity.EXTRA_PLAY_INDEX, playIndex)
    })
}

internal fun MainActivity.showTopMenu(anchor: View) {
    val actions = mutableListOf<Pair<String, () -> Unit>>()
    if (canWrite()) actions += "新建文件夹" to { mkdirDialog() }
    actions += "批量选择…" to { showBatchSelect() }
    actions += "重新扫描服务器" to { connectAndLoad(silent = true) }
    actions += "连接其他服务器" to { showDiscoveryDialog() }
    actions += "收藏与最近…" to { showFavoritesAndRecents() }
    actions += "搜索历史…" to { showSearchHistory() }
    actions += "按类型筛选…" to { chooseTypeFilter() }
    actions += "按大小筛选…" to { chooseSizeFilter() }
    actions += "按时间筛选…" to { chooseTimeFilter() }
    if (hasActiveFilter()) actions += "清除筛选" to {
        typeFilter = "all"; sizeFilter = "all"; timeFilter = "all"
        filterFiles(); toast("已清除筛选")
    }
    showActionSheet("更多", actions)
}
