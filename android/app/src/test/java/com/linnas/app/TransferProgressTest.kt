package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 传输进度与保险箱传输记录的单测。
 *
 * 为什么不依赖 Android:progressPercent / ProgressThrottle / VaultTransferRecords
 * 都是纯 Kotlin 实现(见 TransferProgress.kt),在 JVM 上直接跑,不用 Robolectric。
 */
class TransferProgressTest {

    // ---------- 进度百分比 ----------

    @Test
    fun percentIsZeroWhenTotalUnknown() {
        assertEquals(0, progressPercent(1000, 0))
        assertEquals(0, progressPercent(1000, -1))
    }

    @Test
    fun percentIsZeroWhenNothingDone() {
        assertEquals(0, progressPercent(0, 1000))
    }

    @Test
    fun percentScalesWithDoneBytes() {
        assertEquals(50, progressPercent(512, 1024))
        assertEquals(100, progressPercent(1024, 1024))
    }

    @Test
    fun percentNeverExceedsHundred() {
        // 服务端回报的已传字节可能大于总大小(比如续传起点算错),不能把进度条撑爆
        assertEquals(100, progressPercent(2048, 1024))
    }

    // ---------- 回调节流 ----------

    @Test
    fun throttleReportsFirstSample() {
        val t = ProgressThrottle()
        assertTrue(t.shouldReport(0L, 0L))
    }

    @Test
    fun throttleDropsTinyIncrementsWithinWindow() {
        val t = ProgressThrottle(minBytes = 256 * 1024, minMs = 100)
        assertTrue(t.shouldReport(0L, 0L))
        // 1KB 涨幅,且没到 100ms:不该回调
        assertFalse(t.shouldReport(10L, 1024L))
    }

    @Test
    fun throttleAllowsAfterEnoughBytes() {
        val t = ProgressThrottle(minBytes = 256 * 1024, minMs = 100)
        assertTrue(t.shouldReport(0L, 0L))
        assertTrue(t.shouldReport(10L, 300 * 1024L))
    }

    @Test
    fun throttleAllowsAfterEnoughTime() {
        val t = ProgressThrottle(minBytes = 256 * 1024, minMs = 100)
        assertTrue(t.shouldReport(0L, 0L))
        // 字节没到阈值,但已经过了 100ms:慢速网络下也要让进度条动起来
        assertTrue(t.shouldReport(150L, 1024L))
    }

    @Test
    fun throttleIgnoresNonForwardProgress() {
        val t = ProgressThrottle(minBytes = 256 * 1024, minMs = 100)
        assertTrue(t.shouldReport(0L, 0L))
        assertTrue(t.shouldReport(10L, 300 * 1024L))
        // 重试回到起点:字节数没前进,不该再刷一次
        assertFalse(t.shouldReport(500L, 0L))
    }

    // ---------- 普通列表 / 保险箱列表过滤 ----------

    private fun item(id: String, kind: String) = TransferStore.Item(
        id = id, title = id, fileName = id, kind = kind,
    )

    @Test
    fun normalListHidesVaultItems() {
        val all = listOf(
            item("a", TransferStore.KIND_DOWNLOAD),
            item("b", TransferStore.KIND_ZIP),
            item("c", TransferStore.KIND_VAULT),
            item("d", TransferStore.KIND_VAULT_UPLOAD),
        )
        assertEquals(listOf("a", "b"), normalTransferItems(all).map { it.id })
    }

    @Test
    fun vaultListOnlyShowsVaultItems() {
        val all = listOf(
            item("a", TransferStore.KIND_DOWNLOAD),
            item("c", TransferStore.KIND_VAULT),
            item("d", TransferStore.KIND_VAULT_UPLOAD),
        )
        assertEquals(listOf("c", "d"), vaultTransferItems(all).map { it.id })
    }

    @Test
    fun vaultKindsAreRecognised() {
        assertTrue(isVaultTransferKind(TransferStore.KIND_VAULT))
        assertTrue(isVaultTransferKind(TransferStore.KIND_VAULT_UPLOAD))
        assertFalse(isVaultTransferKind(TransferStore.KIND_DOWNLOAD))
        assertFalse(isVaultTransferKind(TransferStore.KIND_ZIP))
    }

    // ---------- 保险箱传输记录表 ----------

    @Test
    fun recordsStartRunningWithZeroProgress() {
        val r = VaultTransferRecords()
        val rec = r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD, 1000L)
        assertEquals(VaultTransferState.RUNNING, rec.state)
        assertEquals(0, rec.percent)
        assertTrue(rec.active)
    }

    @Test
    fun progressUpdatesPercent() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.progress("id1", 1024)
        assertEquals(50, r.list().first().percent)
    }

    @Test
    fun finishedRecordKeepsFullPercentAndIsInactive() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.progress("id1", 2048)
        r.finish("id1")
        val rec = r.list().first()
        assertEquals(VaultTransferState.DONE, rec.state)
        assertEquals(100, rec.percent)
        assertFalse(rec.active)
    }

    @Test
    fun finishedRecordIgnoresLaterProgress() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.finish("id1")
        r.progress("id1", 100)
        // 已经结束的任务不该再被回调改写
        assertEquals(0, r.list().first().percent)
    }

    @Test
    fun failedRecordKeepsErrorMessage() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.fail("id1", "网络中断")
        val rec = r.list().first()
        assertEquals(VaultTransferState.FAILED, rec.state)
        assertEquals("失败:网络中断", rec.stateText())
    }

    @Test
    fun cancelledRecordIsDetectable() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.cancel("id1")
        assertTrue(r.isCancelled("id1"))
        assertEquals(VaultTransferState.CANCELLED, r.list().first().state)
    }

    @Test
    fun removeDropsRecord() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.remove("id1")
        assertTrue(r.list().isEmpty())
    }

    @Test
    fun clearFinishedKeepsRunningRecords() {
        val r = VaultTransferRecords()
        r.add("done", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.finish("done")
        r.add("failed", "b.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.fail("failed", "boom")
        r.add("run", "c.mp4", 2048, VaultTransferDirection.UPLOAD)
        r.clearFinished()
        assertEquals(listOf("run"), r.list().map { it.id })
    }

    @Test
    fun listIsNewestFirst() {
        val r = VaultTransferRecords()
        r.add("old", "a.mp4", 2048, VaultTransferDirection.UPLOAD, 1000L)
        r.add("new", "b.mp4", 2048, VaultTransferDirection.UPLOAD, 2000L)
        assertEquals(listOf("new", "old"), r.list().map { it.id })
    }

    @Test
    fun pausedRecordStaysActiveAndShowsPercent() {
        val rec = VaultTransferRecord(
            id = "p1", name = "a.mp4", size = 2048, done = 512,
            state = VaultTransferState.PAUSED, direction = VaultTransferDirection.DOWNLOAD,
        )
        assertTrue(rec.active)
        assertEquals(25, rec.percent)
        assertEquals("已暂停 25%", rec.stateText())
    }

    @Test
    fun clearFinishedDropsCancelledRecords() {
        val r = VaultTransferRecords()
        r.add("cancelled", "a.mp4", 2048, VaultTransferDirection.DOWNLOAD)
        r.cancel("cancelled")
        r.clearFinished()
        assertTrue(r.list().isEmpty())
        assertFalse(r.hasActive())
    }

    @Test
    fun hasActiveTracksRunningRecords() {
        val r = VaultTransferRecords()
        r.add("id1", "a.mp4", 2048, VaultTransferDirection.UPLOAD)
        assertTrue(r.hasActive())
        r.finish("id1")
        assertFalse(r.hasActive())
    }
}
