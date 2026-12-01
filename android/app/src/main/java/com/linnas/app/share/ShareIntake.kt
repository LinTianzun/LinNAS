package com.linnas.app.share

import java.net.URLDecoder
import java.util.Locale

/** 分享进来的一份文件;size 为 -1 表示 ContentResolver 拿不到大小。 */
data class ShareFile(
    val uri: String,
    val name: String,
    val size: Long,
    val mime: String,
)

/** 一次分享解析出的内容:文字与文件可以同时存在。 */
data class SharePayload(
    val text: String,
    val files: List<ShareFile>,
) {
    val isEmpty: Boolean get() = text.isBlank() && files.isEmpty()
}

/**
 * 分享入口的纯规则:URI 归并、文件名兜底、大小汇总、默认上传目录。
 *
 * 不依赖 Android 运行时,便于 JVM 单测;Activity 只负责 ContentResolver 查询与 UI。
 */
object ShareIntake {

    /** 大小未知的哨兵值,与上传服务保持一致。 */
    const val UNKNOWN_SIZE = -1L

    /** 合并 EXTRA_STREAM 与 ClipData 的 URI:去空白、去重,保持传入顺序。 */
    fun mergeUris(streams: List<String?>, clipUris: List<String?>): List<String> {
        val out = LinkedHashSet<String>()
        (streams + clipUris).forEach { raw ->
            val value = raw?.trim().orEmpty()
            if (value.isNotEmpty()) out.add(value)
        }
        return out.toList()
    }

    /**
     * 文件名兜底:优先显示名,其次 URI 最后一段(解码),都没有时用「分享文件」。
     * 同时清理服务端 SafeName 不接受的字符,避免上传时才失败。
     */
    fun fallbackName(displayName: String?, uri: String): String {
        val shown = displayName?.trim().orEmpty()
        if (shown.isNotEmpty()) return safeName(shown).ifBlank { "分享文件" }
        val path = uri.substringBefore('?').substringBefore('#')
        val raw = path.substringAfterLast('/').trim()
        val decoded = runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrDefault(raw)
        return safeName(decoded).ifBlank { "分享文件" }
    }

    /** 去掉 Windows / 服务端不接受的文件名字符,并处理保留名。 */
    fun safeName(name: String): String {
        val cleaned = name.trim().map { ch ->
            if (ch in "<>:\"/\\|?*" || ch.code < 0x20) '_' else ch
        }.joinToString("").trim()
        if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") return ""
        val lower = cleaned.lowercase(Locale.US)
        if (lower == "con" || lower == "nul" || lower == "aux") return "${cleaned}_"
        return if (cleaned.length <= 255) cleaned else cleaned.take(255)
    }

    /** 已知大小之和;未知(-1 或 0)不计入。 */
    fun totalKnownSize(sizes: List<Long>): Long = sizes.filter { it > 0 }.sum()

    /** 目标选择弹窗副标题:「3 个文件 · 12.3 MB」,存在未知大小时追加说明。 */
    fun summary(count: Int, sizes: List<Long>): String {
        if (count <= 0) return ""
        val total = totalKnownSize(sizes)
        val unknown = sizes.any { it <= 0 }
        val base = "$count 个文件"
        return when {
            total <= 0 -> if (unknown) "$base · 大小未知" else base
            unknown -> "$base · ${humanSize(total)}（部分大小未知）"
            else -> "$base · ${humanSize(total)}"
        }
    }

    fun humanSize(bytes: Long): String {
        if (bytes < 1024) return "$bytes B"
        val kb = bytes / 1024.0
        if (kb < 1024) return String.format(Locale.US, "%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024) return String.format(Locale.US, "%.1f MB", mb)
        return String.format(Locale.US, "%.2f GB", mb / 1024.0)
    }

    /**
     * 默认上传目录:
     * 1. 最近访问目录中第一个仍属于「可写存储库」的路径;
     * 2. 否则第一个可写存储库根目录;
     * 3. 没有可写存储库时返回 ""。
     */
    fun defaultUploadDir(recentDirs: List<String>, writableLibIds: List<String>): String {
        val ids = writableLibIds.mapNotNull { it.trim().takeIf(String::isNotEmpty) }
        if (ids.isEmpty()) return ""
        val writable = ids.toSet()
        for (raw in recentDirs) {
            val path = raw.trim()
            if (path.isEmpty() || !path.startsWith("/")) continue
            val libId = path.trimStart('/').substringBefore('/')
            if (libId in writable) return path.trimEnd('/').ifBlank { "/$libId" }
        }
        return "/" + ids.first()
    }

    /** 单行文字摘要,供目标选择弹窗展示。 */
    fun snippet(text: String, max: Int = 60): String {
        val oneLine = text.replace('\n', ' ').replace('\r', ' ').trim()
        if (oneLine.length <= max) return oneLine
        return oneLine.take(max.coerceAtLeast(1) - 1) + "…"
    }
}
