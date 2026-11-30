package com.linnas.app

import com.linnas.app.transfer.UploadRows
import com.linnas.app.upload.UploadService
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** v1.8.x 统一进度文案与上传行装配的单元测试。 */
class TransferFormatTest {

    @Test
    fun sizeFormatsBytes() {
        assertEquals("512 B", TransferFormat.size(512))
    }

    @Test
    fun sizeFormatsMb() {
        assertEquals("1.0 MB", TransferFormat.size(1024L * 1024))
    }

    @Test
    fun sizeFormatsGb() {
        assertEquals("1.0 GB", TransferFormat.size(1024L * 1024 * 1024))
    }

    @Test
    fun speedBlankWhenNonPositive() {
        assertEquals("--", TransferFormat.speed(0))
        assertEquals("--", TransferFormat.speed(-5))
    }

    @Test
    fun speedFormatsPerSecond() {
        assertEquals("1.0 MB/s", TransferFormat.speed(1024L * 1024))
    }

    @Test
    fun progressShowsRatioAndPct() {
        assertEquals("5.0 MB / 100.0 MB · 5%", TransferFormat.progress(5L * 1024 * 1024, 100L * 1024 * 1024))
    }

    @Test
    fun progressClampsPct() {
        assertEquals("150.0 MB / 100.0 MB · 100%", TransferFormat.progress(150L * 1024 * 1024, 100L * 1024 * 1024))
    }

    @Test
    fun progressWithSpeed() {
        val s = TransferFormat.progressWithSpeed(5L * 1024 * 1024, 100L * 1024 * 1024, 1024L * 1024)
        assertTrue("should contain speed", s.contains("1.0 MB/s"))
        assertTrue("should contain pct", s.contains("5%"))
    }

    // ---------- UploadRows ----------

    @Test
    fun uploadRowRunning() {
        val row = UploadRows.build("a.mp4", UploadService.ST_RUNNING, 50, 100, SpeedMeter(), 0L)
        assertEquals("上传中 50% · 50 B / 100 B", row.stateText)
        assertTrue(row.showBar)
        assertTrue(row.showAction)
        assertEquals("暂停", row.actionLabel)
    }

    @Test
    fun uploadRowDone() {
        val row = UploadRows.build("a.mp4", UploadService.ST_DONE, 100, 100, SpeedMeter(), 0L)
        assertEquals("已完成", row.stateText)
        assertEquals(100, row.pct)
        assertFalse(row.showBar)
        assertFalse(row.showAction)
    }

    @Test
    fun uploadRowPaused() {
        val row = UploadRows.build("a.mp4", UploadService.ST_PAUSED, 30, 100, SpeedMeter(), 0L)
        assertEquals("继续", row.actionLabel)
        assertTrue(row.showAction)
    }

    @Test
    fun uploadRowFailed() {
        val row = UploadRows.build("a.mp4", "失败:磁盘满", 10, 100, SpeedMeter(), 0L)
        assertEquals("重试", row.actionLabel)
        assertTrue(row.showAction)
    }
}
