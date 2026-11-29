package com.linnas.app

import android.view.View
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- 媒体 ----------

internal fun MainActivity.loadMedia(type: String) {
    mediaEmpty.visibility = View.GONE
    lifecycleScope.launch {
        val all = mutableListOf<Entry>()
        var off = 0
        try {
            while (all.size < 1000) {
                val page = withContext(Dispatchers.IO) { client.media(type, off, 100) }
                if (page.isEmpty()) break
                all += page; off += page.size
                if (page.size < 100) break
            }
        } catch (_: Exception) { }
        withContext(Dispatchers.Main) {
            mediaAll = all   // P2:播放列表来源
            mediaFolderEntries = all
            if (mediaMode == "flat") {
                // 全部模式:平铺展示,所有媒体一屏可见
                mediaAdapter.submit(all)
            } else {
                renderMediaFolder()
            }
            mediaEmpty.visibility = if (all.isEmpty()) View.VISIBLE else View.GONE
        }
    }
}

/**
 * v1.8.0 文件夹模式:像文件页一样按目录浏览媒体。
 * 服务端 /api/media 只返回文件,目录树由 vpath 推导:
 * 当前目录的下一层目录 = 父路径命中当前前缀且再无更深层级的那些目录。
 */
internal fun MainActivity.renderMediaFolder() {
    val cur = mediaFolderPath
    mediaPath.text = if (cur.isEmpty()) "全部媒体(根)" else cur
    val prefix = if (cur.isEmpty()) "/" else "$cur/"
    val childDirs = LinkedHashSet<String>()
    val childFiles = mutableListOf<Entry>()
    for (e in mediaFolderEntries) {
        val vp = e.vpath ?: continue
        if (!vp.startsWith(prefix)) continue
        val rest = vp.substring(prefix.length)
        val slash = rest.indexOf('/')
        if (slash < 0) {
            childFiles += e
        } else {
            childDirs += prefix + rest.substring(0, slash)
        }
    }
    val dirs = childDirs.map { p ->
        Entry(p.substringAfterLast('/'), true, 0L, 0L, p)
    }
    mediaFolderAdapter.submit(dirs + childFiles)
    mediaEmpty.visibility = if (dirs.isEmpty() && childFiles.isEmpty()) View.VISIBLE else View.GONE
}

/** 文件夹模式:当前目录下的直属文件(与 renderMediaFolder 的列表口径一致)。 */
internal fun MainActivity.mediaFolderFiles(): List<Entry> {
    val cur = mediaFolderPath
    val prefix = if (cur.isEmpty()) "/" else "$cur/"
    return mediaFolderEntries.filter { e ->
        val vp = e.vpath ?: return@filter false
        vp.startsWith(prefix) && !vp.substring(prefix.length).contains('/')
    }
}

/** 文件夹模式点目录:进入该目录。 */
internal fun MainActivity.onMediaOpenFolder(e: Entry) {
    val vp = e.vpath ?: return
    mediaFolderStack.add(mediaFolderPath)
    mediaFolderPath = vp
    renderMediaFolder()
}

/** 文件夹模式返回上一级。 */
internal fun MainActivity.mediaFolderBack(): Boolean {
    if (mediaMode != "folder") return false
    val parent = mediaFolderStack.removeLastOrNull() ?: ""
    mediaFolderPath = parent
    renderMediaFolder()
    return true
}

internal fun MainActivity.onMediaOpen(e: Entry) {
    val activity = this
    val vp = e.vpath ?: return
    val ext = e.name.substringAfterLast('.', "").lowercase()
    val transcode = setOf("avi", "rmvb", "rm", "flv", "wmv", "mpg", "mpeg", "vob", "asf", "ogv")
    val (pl, idx) = playlistFor(vp)
    when {
        ext in transcode -> startPlayer(client.streamUrl(vp), e.name, vp, null, pl, idx)
        ext in FileListAdapter.IMAGE -> {
            // 用应用内图片浏览器打开:从媒体页列表筛出所有图片,支持左右滑动
            val imgs = mediaAll.filter { en ->
                !en.isDir && en.name.substringAfterLast('.', "").lowercase() in FileListAdapter.IMAGE
            }.let { if (it.isEmpty()) listOf(e) else it }
            val vpaths = ArrayList<String>()
            val names = ArrayList<String>()
            val urls = ArrayList<String>()
            var start = 0
            imgs.forEachIndexed { i, en ->
                val ivp = en.vpath ?: ""
                vpaths.add(ivp)
                names.add(en.name)
                urls.add(client.rawUrl(ivp))
                if (ivp == vp) start = i
            }
            ImageActivity.start(
                ctx = this,
                vpaths = vpaths,
                names = names,
                urls = urls,
                startIndex = start,
            )
        }
        else -> lifecycleScope.launch {
            val local = OfflineStore.localFile(activity, vp)
            val sub = withContext(Dispatchers.IO) { findSubtitle(vp) }
            val url = local?.let { "file://" + it.absolutePath } ?: client.rawUrl(vp)
            startPlayer(url, e.name, vp, sub, pl, idx)
        }
    }
}
