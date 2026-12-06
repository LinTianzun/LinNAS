package com.linnas.app

import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- OPT-14 第七步:收藏 / 最近 / 搜索历史 / 筛选 + 多选批量操作区 ----------
// 从 MainActivity.kt 原地搬移为扩展函数,纯搬移、零行为变更。

internal fun MainActivity.showFavoritesAndRecents() {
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

internal fun MainActivity.showSearchHistory() {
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

internal fun MainActivity.chooseTypeFilter() {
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

internal fun MainActivity.chooseSizeFilter() {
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

internal fun MainActivity.chooseTimeFilter() {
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
internal fun MainActivity.currentEntries(): List<Entry> =
    allRows.mapNotNull { (it as? ListRow.FileRow)?.e }

internal fun MainActivity.vpathOf(e: Entry): String = e.vpath ?: (curPath.trimEnd('/') + "/" + e.name)

/** 多选对话框:勾选若干条目后进入批量操作。 */
internal fun MainActivity.showBatchSelect(preselect: String? = null) {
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

internal fun MainActivity.showBatchActions(picked: List<Entry>) {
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
internal fun MainActivity.batchMediaHide(vps: List<String>, hidden: Boolean) {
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

internal fun MainActivity.confirmBatchDelete(picked: List<Entry>) {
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

internal fun MainActivity.batchTransfer(vps: List<String>, dest: String, move: Boolean) {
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

internal fun MainActivity.batchOffline(picked: List<Entry>) {
    val files = picked.filter { !it.isDir }
    if (files.isEmpty()) { toast("只有文件可以离线缓存"); return }
    val activity = this
    lifecycleScope.launch {
        var started = 0
        for (e in files) {
            if (OfflineDownloader.start(activity, vpathOf(e), e.name, e.size)) started++
        }
        toast("已加入离线缓存 $started 项")
        selectTab(2)
        refreshTransfers()
    }
}
