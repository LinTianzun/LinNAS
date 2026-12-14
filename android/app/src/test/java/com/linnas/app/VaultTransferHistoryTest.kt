package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultTransferHistoryTest {

    private fun server(
        name: String,
        kind: String = "upload",
        time: Long = 200L,
        size: Long = 100L,
    ) = VaultServerTransfer("id_$name", time, "alice", kind, name, size, "")

    @Test
    fun serverRecordsBecomeCompletedRowsWithDirection() {
        val rows = mergeVaultTransferRecords(
            emptyList(), emptyList(), listOf(server("a.mkv"), server("b.mkv", "download"))
        )
        assertEquals(2, rows.size)
        assertEquals("a.mkv", rows[0].name) // 新的在前
        assertEquals(VaultTransferDirection.UPLOAD, rows[0].direction)
        assertEquals(VaultTransferState.DONE, rows[0].state)
        assertEquals(100L, rows[0].done)
        assertEquals(VaultTransferDirection.DOWNLOAD, rows[1].direction)
        assertEquals("导入按上传、导出按下载", VaultTransferDirection.UPLOAD, vaultServerDirection("import"))
        assertEquals(VaultTransferDirection.DOWNLOAD, vaultServerDirection("export"))
    }

    @Test
    fun localActiveSurvivesAndDoneIsReplacedByServerVersion() {
        val running = VaultTransferRecord(
            "local_run", "run.mkv", 100L, 10L, VaultTransferState.RUNNING,
            VaultTransferDirection.UPLOAD, createdAt = 100_000L,
        )
        val done = VaultTransferRecord(
            "local_done", "done.mkv", 100L, 100L, VaultTransferState.DONE,
            VaultTransferDirection.UPLOAD, createdAt = 190_000L,
        )
        // 服务端时间与本地 done 相差 10 秒内 → 视为同一条,本地重复项让位。
        val rows = mergeVaultTransferRecords(
            listOf(running, done), emptyList(),
            listOf(server("done.mkv", time = 190), server("other.mkv", time = 300)),
        )
        assertEquals(3, rows.size)
        assertTrue(rows.any { it.id == "local_run" && it.state == VaultTransferState.RUNNING })
        assertTrue(rows.none { it.id == "local_done" })
        assertTrue(rows.any { it.id == "srv_id_done.mkv" && it.createdAt == 190_000L })
        assertTrue(rows.any { it.name == "other.mkv" })
    }

    @Test
    fun serverDownFallsBackToLocalRows() {
        val done = VaultTransferRecord(
            "local_done", "offline.mkv", 100L, 100L, VaultTransferState.DONE,
            VaultTransferDirection.UPLOAD, createdAt = 200_000L,
        )
        val rows = mergeVaultTransferRecords(listOf(done), emptyList(), emptyList())
        assertEquals(listOf("local_done"), rows.map { it.id })
    }
}
