package com.linnas.app

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.lifecycle.lifecycleScope
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.linnas.app.transfer.TransferService
import com.linnas.app.upload.UploadService
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** v1.8.0 打开已完成的下载文件(content:// 走系统查看器,file:// 走 FileProvider)。 */
internal fun MainActivity.openTransferFile(item: TransferStore.Item) {
    val uri = item.localUri.ifBlank { toast("暂无可用文件"); return }
    val mime = item.mime.ifBlank { "application/octet-stream" }
    try {
        startActivity(Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(Uri.parse(uri), mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        })
    } catch (e: Exception) {
        toast("没有可用的打开方式:${e.message}")
    }
}

/** 离线缓存完成:直接播放本机文件(图片走系统查看器)。 */
internal fun MainActivity.playOffline(o: OfflineStore.Item) {
    val f = OfflineStore.localFile(this, o.vpath)
    if (f == null) { toast("本地缓存文件不存在,请重新缓存"); return }
    val ext = o.name.substringAfterLast('.', "").lowercase()
    if (ext in FileListAdapter.IMAGE) { openOfflineGallery(o); return }
    val (pl, idx) = playlistFor(o.vpath)
    startPlayer("file://" + f.absolutePath, o.name, o.vpath, null, pl, idx)
}

/** 把应用内离线缓存另存到用户选的下载目录(SAF),方便在「文件」里找到。 */
internal fun MainActivity.exportOffline(o: OfflineStore.Item) {
    val activity = this
    val src = OfflineStore.localFile(this, o.vpath)
    if (src == null) { toast("本地缓存文件不存在"); return }
    val tree = UiPrefs.downloadTreeUri(this)
    if (tree.isBlank()) {
        toast("请先选择下载文件夹")
        showDownloadDirDialog()
        return
    }
    lifecycleScope.launch {
        val ok = withContext(Dispatchers.IO) { copyToDownloadTree(tree, src, o.name) }
        val where = UiPrefs.downloadTreeName(activity).ifBlank { "下载目录" }
        toast(if (ok) "已另存到「$where」" else "另存失败,请重试")
    }
}

internal fun MainActivity.copyToDownloadTree(treeUri: String, src: File, name: String): Boolean {
    return try {
        val tree = Uri.parse(treeUri)
        val parent = DocumentsContract.buildDocumentUriUsingTree(
            tree, DocumentsContract.getTreeDocumentId(tree)
        )
        val doc = DocumentsContract.createDocument(contentResolver, parent, mimeOf(name), name)
            ?: return false
        contentResolver.openOutputStream(doc)?.use { out ->
            src.inputStream().use { it.copyTo(out) }
        } ?: return false
        true
    } catch (_: Exception) {
        false
    }
}

internal fun MainActivity.mimeOf(name: String): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    return when (ext) {
        in FileListAdapter.VIDEO -> "video/*"
        in FileListAdapter.AUDIO -> "audio/*"
        in FileListAdapter.IMAGE -> "image/*"
        "apk" -> "application/vnd.android.package-archive"
        "zip" -> "application/zip"
        "pdf" -> "application/pdf"
        "txt" -> "text/plain"
        else -> "application/octet-stream"
    }
}

// ---------- 传输 ----------

/**
 * 上传进度条的定时刷新器。
 *
 * 为什么需要它:refreshTransfers() 只在手动操作时被调用,上传过程中没人重画进度条,
 * LinearProgressIndicator 会一直停在旧值。这里用独立的 Handler 每 400ms 只刷上传区
 * renderUploads(),不整页 refreshTransfers() —— 离线缓存/下载区不受影响,不会闪烁。
 *
 * 生命周期:传输页可见时运行(pageTransfers.visibility == VISIBLE 才续跑),
 * 离开页签自动停;Activity 销毁时也自动停,不会泄漏 Handler。
 */
private const val TRANSFER_TICK_MS = 400L

// 扩展函数没法给 MainActivity 加字段,而定时器状态必须和 Activity 一对一,
// 所以放 WeakHashMap:Activity 被回收后条目自动消失,不会把 Activity 钉在内存里。
private val tickerHandlers = java.util.WeakHashMap<MainActivity, Handler>()
private val tickerRunnables = java.util.WeakHashMap<MainActivity, Runnable>()
private val tickerObservers = java.util.WeakHashMap<MainActivity, androidx.lifecycle.LifecycleEventObserver>()

/**
 * 启动(或确保在跑)上传进度定时器;重复调用幂等。
 *
 * 生命周期完全由生命周期观察者兜底:
 *  - ON_STOP(离开页面/退到后台):停掉,不在后台空转;
 *  - ON_START:如果还有上传任务,重新拉起;
 *  - ON_DESTROY:一定停掉并解除观察者,Handler 不会继续持有 Activity(防泄漏)。
 * 观察者用生命周期而不是改 MainActivity 的 onDestroy,是因为 MainActivity.kt
 * 正在被另一个 agent 拆分重构,不能去动它。
 */
internal fun MainActivity.startTransferTicker() {
    if (tickerObservers.containsKey(this)) {
        // 观察者已挂上,只要保证定时器在跑即可
        if (!tickerHandlers.containsKey(this) && UploadService.progress.isNotEmpty()) {
            postTransferTick()
        }
        return
    }
    val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
        when (event) {
            androidx.lifecycle.Lifecycle.Event.ON_START ->
                if (UploadService.progress.isNotEmpty()) postTransferTick()
            androidx.lifecycle.Lifecycle.Event.ON_STOP -> stopTransferTicker()
            androidx.lifecycle.Lifecycle.Event.ON_DESTROY -> {
                stopTransferTicker()
                tickerObservers.remove(this)?.let { lifecycle.removeObserver(it) }
            }
            else -> Unit
        }
    }
    tickerObservers[this] = observer
    lifecycle.addObserver(observer)
    if (UploadService.progress.isNotEmpty()) postTransferTick()
}

/** 真正把定时器跑起来(可重复调用,内部保证只有一个 runnable 在队列里)。 */
private fun MainActivity.postTransferTick() {
    if (tickerHandlers.containsKey(this)) return
    val handler = Handler(Looper.getMainLooper())
    tickerHandlers[this] = handler
    val runnable = object : Runnable {
        override fun run() {
            // Activity 已销毁:立即停,防止持有 Activity 引用造成泄漏
            if (isFinishing || isDestroyed) {
                tickerHandlers.remove(this@postTransferTick)
                tickerRunnables.remove(this@postTransferTick)
                return
            }
            // 只有传输页真的可见才刷;否则停掉,等下次回到传输页时由 refreshTransfers() 再拉起
            val page = findViewById<View>(R.id.pageTransfers)
            if (page == null || page.visibility != View.VISIBLE) {
                tickerHandlers.remove(this@postTransferTick)
                tickerRunnables.remove(this@postTransferTick)
                return
            }
            renderUploads()
            // 上传队列空了就停,避免没任务时还空转
            if (UploadService.progress.isEmpty()) {
                tickerHandlers.remove(this@postTransferTick)
                tickerRunnables.remove(this@postTransferTick)
                return
            }
            handler.postDelayed(this, TRANSFER_TICK_MS)
        }
    }
    tickerRunnables[this] = runnable
    handler.post(runnable)
}

/** 停掉上传进度定时器(离开传输页 / Activity 停止 / 销毁时调用)。 */
internal fun MainActivity.stopTransferTicker() {
    val handler = tickerHandlers.remove(this) ?: return
    val runnable = tickerRunnables.remove(this)
    if (runnable != null) handler.removeCallbacks(runnable)
}

internal fun MainActivity.refreshTransfers() {
    // 有上传任务在跑时顺手把 400ms 刷新器拉起来(离开页签它自会停);
    // 没有任务时不必启动,定时器空转没意义。
    if (UploadService.progress.isNotEmpty()) startTransferTicker()
    renderUploads()
    renderOffline()
    renderDownloads()
}

// ---------- 上传区 ----------

internal fun MainActivity.renderUploads() {
    val tasks = UploadService.progress.values.toList()
    transferEmpty.visibility = if (tasks.isEmpty()) View.VISIBLE else View.GONE
    // 每秒重建整列表会让进度条动画反复从 0 重播(闪烁),改成按任务名复用行视图:
    // 新出现的任务才 inflate,已有的任务只更新文字与进度。
    val used = mutableSetOf<String>()
    for (t in tasks) {
        used.add(t.name)
        val v = uploadViews[t.name] ?: layoutInflater.inflate(R.layout.item_transfer, transferList, false).also {
            uploadViews[t.name] = it
            transferList.addView(it)
        }
        // 状态→文案/进度/按钮 的计算交给纯函数装配(可单测),视图只渲染模型
        val row = com.linnas.app.transfer.UploadRows.build(
            t.name, t.state, t.sent, t.size,
            uploadSpeeds.getOrPut(t.name) { SpeedMeter() },
            System.currentTimeMillis(),
        )
        v.findViewById<TextView>(R.id.tname).text = row.name
        v.findViewById<TextView>(R.id.tstate).text = row.stateText
        val speed = v.findViewById<TextView>(R.id.tspeed)
        speed.text = row.speedText
        speed.visibility = if (row.speedText.isBlank()) View.GONE else View.VISIBLE
        val bar = v.findViewById<LinearProgressIndicator>(R.id.tprog)
        bar.max = 100
        // 完成后满格进度条会让人以为还在上传 —— 直接隐藏
        val target = row.pct
        bar.visibility = if (row.showBar) View.VISIBLE else View.GONE
        // 用 tag 记住上次设置的百分比再比较:bar.progress 是异步动画值,
        // setProgressCompat 刚调用完立刻读,可能还没到位,靠它判断会误判导致动画重播。
        if (v.tag != target) {
            v.tag = target
            bar.setProgressCompat(target, true)
        }
        val btn = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tact)
        btn.visibility = if (row.showAction) View.VISIBLE else View.GONE
        btn.text = row.actionLabel
        btn.setOnClickListener {
            when {
                t.state == UploadService.ST_RUNNING || t.state == UploadService.ST_QUEUED ->
                    UploadService.pause(this, t.name)
                t.state == UploadService.ST_PAUSED || t.state.startsWith("失败") ->
                    UploadService.resume(this, t.name)
                else -> UploadService.cancel(this, t.name)
            }
            refreshTransfers()
        }
        val clear = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tclear)
        clear.visibility = if (row.showAction) View.GONE else View.VISIBLE
        clear.setOnClickListener {
            UploadService.progress.remove(t.name)
            uploadSpeeds.remove(t.name)
            refreshTransfers()
        }
        v.findViewById<View>(R.id.tmore).visibility = View.GONE
    }
    // 移除已经不在队列里的旧行
    val gone = uploadViews.keys - used
    for (name in gone) {
        uploadViews.remove(name)?.let { transferList.removeView(it) }
    }
}

// ---------- 离线缓存区 ----------

internal fun MainActivity.renderOffline() {
    val activity = this
    val offlineList = findViewById<LinearLayout>(R.id.offlineList)
    val offlineEmpty = findViewById<View>(R.id.offlineEmpty)
    offlineList.removeAllViews()
    offlineViews.clear()
    val offs = OfflineStore.all(this)
    offlineEmpty.visibility = if (offs.isEmpty()) View.VISIBLE else View.GONE
    for (o in offs) {
        val v = layoutInflater.inflate(R.layout.item_transfer, offlineList, false)
        offlineViews[o.vpath] = v
        val pct = o.percent
        v.findViewById<TextView>(R.id.tname).text = o.name
        v.findViewById<TextView>(R.id.tstate).text = when (o.status) {
            OfflineStore.ST_DOWNLOADING -> "缓存中 $pct%"
            OfflineStore.ST_PAUSED -> "已暂停 $pct%"
            OfflineStore.ST_DONE -> if (o.savedUri.isNotBlank())
                "已缓存 · 已保存到「${UiPrefs.downloadTreeName(this).ifBlank { "下载目录" }}」"
            else "已缓存 · 仅本应用可播"
            else -> "失败: ${o.msg}"
        }
        val ospeed = v.findViewById<TextView>(R.id.tspeed)
        val offSpeed = if (o.status == OfflineStore.ST_DOWNLOADING && o.speedBps > 0)
            SpeedMeter.format(o.speedBps) else ""
        ospeed.text = offSpeed
        ospeed.visibility = if (offSpeed.isBlank()) View.GONE else View.VISIBLE
        val bar = v.findViewById<LinearProgressIndicator>(R.id.tprog)
        bar.max = 100
        // 完成后满格进度条会让人以为还在下载 —— 直接隐藏
        bar.visibility = if (o.status == OfflineStore.ST_DONE) View.GONE else View.VISIBLE
        if (bar.visibility == View.VISIBLE) {
            if (bar.progress != pct) bar.setProgressCompat(pct, true)
        }
        val btn = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tact)
        btn.visibility = View.VISIBLE
        btn.text = when (o.status) {
            OfflineStore.ST_DONE -> "打开"
            OfflineStore.ST_PAUSED -> "继续"
            OfflineStore.ST_FAILED -> "重试"
            else -> "暂停"
        }
        btn.setOnClickListener {
            when (o.status) {
                OfflineStore.ST_DONE -> playOffline(o)
                OfflineStore.ST_PAUSED, OfflineStore.ST_FAILED -> lifecycleScope.launch {
                    if (!OfflineDownloader.resume(activity, o.vpath, o.name, o.size)) {
                        toast("无法恢复离线缓存，请重试")
                    }
                    refreshTransfers()
                }
                else -> {
                    OfflineDownloader.pause(this, o.vpath)
                    refreshTransfers()
                }
            }
        }
        val more = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tmore)
        more.visibility = if (o.status == OfflineStore.ST_DONE && o.savedUri.isBlank()) View.VISIBLE else View.GONE
        more.text = "另存"
        more.setOnClickListener { exportOffline(o) }
        val clear = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tclear)
        clear.visibility = View.VISIBLE
        clear.text = if (o.status == OfflineStore.ST_DONE) "移除" else "取消"
        clear.setOnClickListener { confirmRemoveOffline(o) }
        // 长按卡片删除离线缓存(与「移除」一致)
        v.setOnLongClickListener { confirmRemoveOffline(o); true }
        offlineList.addView(v)
    }
}

// ---------- 下载区 ----------

internal fun MainActivity.renderDownloads() {
    downloadList.removeAllViews()
    downloadViews.clear()
    // 保险箱下载( kind=vault )属于隐私文件,不能出现在普通传输页 —— 只在保险箱页显示
    val downloads = normalTransferItems(TransferStore.all(this))
    downloadEmpty.visibility = if (downloads.isEmpty()) View.VISIBLE else View.GONE
    for (d in downloads) {
        val v = layoutInflater.inflate(R.layout.item_transfer, downloadList, false)
        downloadViews[d.id] = v
        v.findViewById<TextView>(R.id.tname).text = d.title
        val stateText = when (d.state) {
            TransferStore.ST_DONE -> "已保存 · " + (
                if (d.localUri.startsWith("content:"))
                    UiPrefs.downloadTreeName(this).ifBlank { "所选文件夹" }
                else "应用私有目录"
            ) + " · " + d.fileName
            TransferStore.ST_FAILED -> "失败:${d.error}"
            TransferStore.ST_CANCELLED -> "已取消"
            TransferStore.ST_PAUSED -> "已暂停 ${d.percent}%" + bytesDetail(d.done, d.total)
            TransferStore.ST_QUEUED -> "排队中"
            else -> "${d.percent}%" + bytesDetail(d.done, d.total)
        }
        v.findViewById<TextView>(R.id.tstate).text = stateText
        val dspeed = v.findViewById<TextView>(R.id.tspeed)
        val dlSpeed = if (d.state != TransferStore.ST_DONE && d.state != TransferStore.ST_PAUSED &&
            d.state != TransferStore.ST_QUEUED && d.speedBps > 0
        ) SpeedMeter.format(d.speedBps) else ""
        dspeed.text = dlSpeed
        dspeed.visibility = if (dlSpeed.isBlank()) View.GONE else View.VISIBLE
        val bar = v.findViewById<LinearProgressIndicator>(R.id.tprog)
        bar.max = 100
        val pct = if (d.total > 0 && d.state != TransferStore.ST_DONE) d.percent else 100
        bar.visibility = if (d.state == TransferStore.ST_DONE) View.GONE else View.VISIBLE
        if (bar.visibility == View.VISIBLE && bar.progress != pct) bar.setProgressCompat(pct, true)
        val btn = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tact)
        when (d.state) {
            TransferStore.ST_DONE -> {
                btn.visibility = View.VISIBLE
                btn.text = "打开"
                btn.setOnClickListener { openTransferFile(d) }
            }
            TransferStore.ST_PAUSED, TransferStore.ST_FAILED -> {
                btn.visibility = View.VISIBLE
                btn.text = "继续"
                btn.setOnClickListener { TransferService.resume(this, d.id); refreshTransfers() }
            }
            TransferStore.ST_CANCELLED -> btn.visibility = View.GONE
            else -> {
                btn.visibility = View.VISIBLE
                btn.text = "暂停"
                btn.setOnClickListener { TransferService.pause(this, d.id); refreshTransfers() }
            }
        }
        val clear = v.findViewById<com.google.android.material.button.MaterialButton>(R.id.tclear)
        clear.visibility = View.VISIBLE
        clear.text = if (d.state == TransferStore.ST_DONE) "删除" else "取消"
        clear.setOnClickListener {
            if (d.state == TransferStore.ST_DONE) {
                confirmDeleteDownload(d)
            } else {
                // 未完成的下载:只取消任务并移除记录(本地仅有 .part 临时文件,不涉及用户文件)
                TransferService.cancel(this, d.id)
                TransferStore.remove(this, d.id)
                refreshTransfers()
            }
        }
        // 长按整张卡片也能删除(与「删除」按钮一致)
        v.setOnLongClickListener { confirmDeleteDownload(d); true }
        v.findViewById<View>(R.id.tmore).visibility = View.GONE
        downloadList.addView(v)
    }
}

/**
 * 详细进度后缀:` · 5.0 MB / 100.0 MB`(总大小未知时为空)。
 */
private fun MainActivity.bytesDetail(done: Long, total: Long): String =
    if (total > 0) " · ${TransferFormat.size(done)} / ${TransferFormat.size(total)}" else ""

/**
 * 删除传输记录对应的本地文件。
 *  - SAF 下载(content:// 由系统文档提供)直接用 DocumentsContract.deleteDocument;
 *  - 本应用 FileProvider 的 content:// 不支持 deleteDocument,映射回私有目录里的真实文件再删;
 *  - file:// 或纯路径用 File(path).delete()。
 * 返回是否真的删掉了文件(记录本身由调用方移除)。
 */
internal fun MainActivity.deleteLocalUri(localUri: String): Boolean {
    if (localUri.isBlank()) return false
    val uri = Uri.parse(localUri)
    if (uri.scheme == "content") {
        val byDoc = runCatching { DocumentsContract.deleteDocument(contentResolver, uri) }.getOrDefault(false)
        if (byDoc) return true
        return runCatching {
            val f = fileProviderToFile(uri)
            f != null && f.isFile && f.delete()
        }.getOrDefault(false)
    }
    val path = if (uri.scheme == "file") uri.path else localUri
    if (path.isNullOrBlank()) return false
    return runCatching { File(path).let { it.isFile && it.delete() } }.getOrDefault(false)
}

/** 把本应用 FileProvider 的 content:// 映射回私有目录文件(根名见 res/xml/file_paths.xml)。 */
internal fun MainActivity.fileProviderToFile(uri: Uri): File? {
    if (uri.authority != "$packageName.fileprovider") return null
    val segs = uri.pathSegments
    if (segs.size < 2) return null
    val rel = segs.drop(1).joinToString("/")
    val base = when (segs[0]) {
        "downloads" -> File(getExternalFilesDir(null) ?: filesDir, "Download")
        "offline" -> File(getExternalFilesDir(null) ?: filesDir, "offline")
        "internal" -> filesDir
        "cache" -> cacheDir
        else -> return null
    }
    return File(base, rel)
}

/** 删除一条下载(记录 + 本地文件),二次确认。 */
internal fun MainActivity.confirmDeleteDownload(d: TransferStore.Item) {
    val sheet = Sheet(this, "删除「${d.title}」?", "下载记录与本地文件将一并删除,无法恢复")
    sheet.danger("删除") {
        sheet.dismiss()
        if (d.state != TransferStore.ST_DONE) TransferService.cancel(this, d.id)
        deleteLocalUri(d.localUri)
        // 私有目录下载中断留下的 .part 残留一起清掉
        if (d.treeUri.isBlank()) {
            val part = TransferService.partFile(this, d.fileName.ifBlank { d.title })
            if (part.exists()) part.delete()
        }
        TransferStore.remove(this, d.id)
        refreshTransfers()
        toast("已删除")
    }
    sheet.tonal("取消") { sheet.dismiss() }
    sheet.show()
}

/** 删除一条离线缓存(记录 + offline 目录文件 + 可选 SAF 副本),二次确认。 */
internal fun MainActivity.confirmRemoveOffline(o: OfflineStore.Item) {
    val done = o.status == OfflineStore.ST_DONE
    val sheet = Sheet(
        this,
        if (done) "移除离线缓存" else "取消离线缓存",
        "「${o.name}」的本机缓存文件将被删除,服务器文件不受影响",
    )
    sheet.danger(if (done) "移除" else "取消下载") {
        sheet.dismiss()
        if (!done) OfflineDownloader.cancel(this, o.vpath)  // 内部已取消任务并移除记录
        if (o.savedUri.isNotBlank()) deleteLocalUri(o.savedUri)
        OfflineStore.remove(this, o.vpath)                   // 删 offline 目录文件 + .part + 记录
        refreshTransfers()
        toast("已移除缓存")
    }
    sheet.tonal("取消") { sheet.dismiss() }
    sheet.show()
}

internal fun MainActivity.enqueueUpload(uri: Uri) {
    val name = queryName(uri) ?: "file_${System.currentTimeMillis()}"
    val size = querySize(uri)
    UploadService.startUpload(this, uri, name, size, curPath)
    toast("已加入上传队列: $name")
    refreshTransfers()
}

internal fun MainActivity.queryName(uri: Uri): String? = contentResolver.query(uri, null, null, null, null)?.use { c ->
    val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
    if (i >= 0 && c.moveToFirst()) c.getString(i) else null
}

internal fun MainActivity.querySize(uri: Uri): Long = contentResolver.query(uri, null, null, null, null)?.use { c ->
    val i = c.getColumnIndex(OpenableColumns.SIZE)
    if (i >= 0 && c.moveToFirst()) c.getLong(i) else 0L
} ?: 0L
