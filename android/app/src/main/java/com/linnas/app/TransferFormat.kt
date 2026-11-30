package com.linnas.app

import java.util.Locale

/**
 * 传输进度的统一文案:详细到「已完成 / 总量」和速度,
 * 例如 `5.0 MB / 100.0 MB · 12.3 MB/s`。
 * 纯逻辑,便于单元测试。
 */
object TransferFormat {

    fun size(bytes: Long): String {
        if (bytes < 1024) return "$bytes B"
        val units = arrayOf("KB", "MB", "GB", "TB")
        var v = bytes.toDouble() / 1024
        var i = 0
        while (v >= 1024 && i < units.size - 1) {
            v /= 1024
            i++
        }
        return String.format(Locale.US, "%.1f %s", v, units[i])
    }

    fun speed(bytesPerSec: Long): String =
        if (bytesPerSec <= 0) "--" else size(bytesPerSec) + "/s"

    /** 详细进度:`5.0 MB / 100.0 MB · 42%`。 */
    fun progress(done: Long, total: Long): String {
        if (total <= 0) return size(done)
        val pct = ((done.toDouble() / total) * 100).toInt().coerceIn(0, 100)
        return "${size(done)} / ${size(total)} · $pct%"
    }

    /** 带速度的详细进度:`5.0 MB / 100.0 MB · 12.3 MB/s`。 */
    fun progressWithSpeed(done: Long, total: Long, bytesPerSec: Long): String {
        val base = progress(done, total)
        return if (bytesPerSec > 0) "$base · ${speed(bytesPerSec)}" else base
    }
}
