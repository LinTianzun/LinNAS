package com.linnas.app

import android.content.res.ColorStateList
import android.view.View
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- 导航 ----------

internal fun MainActivity.setupBottomNav() {
    val nav = findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav)
    val states = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
    val csl = ColorStateList(states, intArrayOf(ThemeColors.primary(this), ThemeColors.textDim(this)))
    nav.itemIconTintList = csl
    nav.itemTextColor = csl
    nav.setOnItemSelectedListener { item ->
        currentTab = item.itemId
        UiPrefs.setLastTab(this, item.itemId)
        findViewById<View>(R.id.pageFiles).visibility = if (item.itemId == R.id.tab_files) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageMedia).visibility = if (item.itemId == R.id.tab_media) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageTransfers).visibility = if (item.itemId == R.id.tab_transfers) View.VISIBLE else View.GONE
        findViewById<View>(R.id.pageSettings).visibility = if (item.itemId == R.id.tab_settings) View.VISIBLE else View.GONE
        findViewById<View>(R.id.fabUpload).visibility =
            if (item.itemId == R.id.tab_files && canWrite()) View.VISIBLE else View.GONE
        when (item.itemId) {
            R.id.tab_media -> loadMedia(mediaType)
            R.id.tab_transfers -> { refreshTransfers(); updateBackupStatus() }
            R.id.tab_settings -> bindSettings()
        }
        true
    }
    restoreTab()
}

/** 主题切换会 recreate 重建 Activity:恢复上次所在的 tab,而不是回到文件页。 */
internal fun MainActivity.restoreTab() {
    val id = UiPrefs.lastTab(this)
    if (id == R.id.tab_files) return
    findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav)
        .selectedItemId = id
}

/** 切到底部导航 tab:0 文件 / 1 媒体 / 2 传输 / 3 设置。 */
internal fun MainActivity.selectTab(index: Int) {
    val id = intArrayOf(R.id.tab_files, R.id.tab_media, R.id.tab_transfers, R.id.tab_settings)[index]
    findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav)
        .selectedItemId = id
}

internal fun MainActivity.handleBack() {
    // 媒体页文件夹模式:先在目录树里返回上一级
    if (currentTab == R.id.tab_media && mediaFolderBack()) return
    if (currentTab != R.id.tab_files) {
        (findViewById<com.google.android.material.bottomnavigation.BottomNavigationView>(R.id.bottomNav))
            .selectedItemId = R.id.tab_files
        return
    }
    when {
        curPath.isEmpty() -> { moveTaskToBack(true) }
        crumbs.size > 1 -> navigateTo(crumbs[crumbs.size - 2].second)
        else -> showRoot()
    }
}

internal fun MainActivity.navigateTo(vpath: String) {
    if (vpath.isEmpty()) { showRoot(); return }
    val idx = crumbs.indexOfFirst { it.second == vpath }
    if (idx >= 0) while (crumbs.size > idx + 1) crumbs.removeAt(crumbs.size - 1)
    curPath = vpath
    loadDir()
}

internal fun MainActivity.loadDir() {
    val path = curPath
    if (path.isEmpty()) { showRoot(); return }
    lifecycleScope.launch {
        try {
            val resp = withContext(Dispatchers.IO) { client.ls(path) }
            withContext(Dispatchers.Main) {
                allRows = resp.entries.map { ListRow.FileRow(it) }
                filterFiles()
                filesEmpty.visibility = if (resp.entries.isEmpty()) View.VISIBLE else View.GONE
                renderCrumbs()
            }
        } catch (e: Exception) {
            toast("加载失败: ${e.message}")
        }
    }
}

internal fun MainActivity.filterFiles() {
    val raw = searchInput.text?.toString()?.trim().orEmpty()
    val q = raw.lowercase()
    if (q.length >= 2) FavoritesStore.addSearch(this, raw)
    val byQuery = if (q.isEmpty()) allRows else allRows.filter {
        when (it) {
            is ListRow.Lib -> it.lib.name.lowercase().contains(q)
            is ListRow.FileRow -> it.e.name.lowercase().contains(q)
        }
    }
    applyAndSubmit(byQuery.filter { rowMatchesFilters(it) })
    runCatching {
        findViewById<com.google.android.material.button.MaterialButton>(R.id.btnSort)
            .text = sortLabelText()
    }
}

/** v1.8.0 类型 / 大小 / 时间筛选(委托 FileFilters 纯函数,便于单测)。 */
internal fun MainActivity.rowMatchesFilters(row: ListRow): Boolean {
    if (row !is ListRow.FileRow) return true
    return FileFilters.matches(row.e, typeFilter, sizeFilter, timeFilter, System.currentTimeMillis())
}

internal fun MainActivity.hasActiveFilter(): Boolean =
    typeFilter != "all" || sizeFilter != "all" || timeFilter != "all"

internal fun MainActivity.sortLabelText(): String {
    val k = when (sortKey) { "size" -> "大小"; "mtime" -> "时间"; else -> "名称" }
    val base = k + (if (sortAsc) " ↑" else " ↓")
    return if (hasActiveFilter()) "$base ·筛" else base
}

/** v1.8.0:媒体库按父文件夹分组(库根用库名,子目录用目录名)。 */
internal fun MainActivity.groupByFolder(entries: List<Entry>): List<Pair<String, List<Entry>>> {
    val map = LinkedHashMap<String, MutableList<Entry>>()
    for (e in entries) {
        val vp = e.vpath ?: ""
        val parent = if (vp.isBlank()) "" else vp.substringBeforeLast('/', "")
        val label = libs.firstOrNull { parent == "/" + it.id }?.name
            ?: parent.substringAfterLast('/').ifBlank { "根目录" }
        map.getOrPut(label) { mutableListOf() }.add(e)
    }
    return map.map { it.key to (it.value as List<Entry>) }
}

internal fun MainActivity.renderCrumbs() {
    val activity = this
    crumbsBar.removeAllViews()
    if (crumbs.isEmpty()) {
        crumbsBar.addView(chip("存储库", true) { showRoot() })
        return
    }
    crumbs.forEachIndexed { i, (label, vp) ->
        if (i > 0) {
            val sep = TextView(this).apply {
                text = "/"
                setTextColor(ThemeColors.outline(activity))
                textSize = 12f
                setPadding(dp(2), 0, dp(2), 0)
            }
            crumbsBar.addView(sep)
        }
        crumbsBar.addView(chip(label, i == crumbs.size - 1) { navigateTo(vp) })
    }
}

internal fun MainActivity.chip(label: String, active: Boolean, onClick: () -> Unit): TextView {
    val activity = this
    return TextView(this).apply {
        text = label
        setTextColor(
            if (active) ThemeColors.primary(activity)
            else ThemeColors.textDim(activity)
        )
        textSize = 13f
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
        maxWidth = dp(150)
        setPadding(dp(11), dp(6), dp(11), dp(6))
        background = ContextCompat.getDrawable(activity, R.drawable.bg_pill)
        setOnClickListener { onClick() }
    }
}
