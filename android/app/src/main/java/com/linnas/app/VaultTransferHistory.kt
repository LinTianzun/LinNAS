package com.linnas.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * 服务端保险箱传输记录(GET /api/vault/transfers 的一条)。
 * 服务端只记录「已成功」的 content 搬运:上传 / 下载 / 导入 / 导出。
 */
data class VaultServerTransfer(
    val id: String,
    val timeSeconds: Long,
    val user: String,
    val kind: String,
    val name: String,
    val size: Long,
    val path: String,
)

/** 解析服务端传输列表;坏数据逐条跳过,不让一条异常拖垮整个面板。 */
fun parseVaultServerTransfers(body: String): List<VaultServerTransfer> = try {
    val arr = JSONObject(body).optJSONArray("items") ?: JSONArray()
    (0 until arr.length()).mapNotNull { i ->
        val o = arr.optJSONObject(i) ?: return@mapNotNull null
        val name = o.optString("name")
        if (name.isBlank()) return@mapNotNull null
        VaultServerTransfer(
            id = o.optString("id"),
            timeSeconds = o.optLong("time"),
            user = o.optString("user"),
            kind = o.optString("kind"),
            name = name,
            size = o.optLong("size"),
            path = o.optString("path"),
        )
    }
} catch (_: Exception) {
    emptyList()
}

/** 服务端 kind → 界面方向;import 归上传,export 归下载。 */
fun vaultServerDirection(kind: String): String = when (kind) {
    "upload", "import" -> VaultTransferDirection.UPLOAD
    else -> VaultTransferDirection.DOWNLOAD
}

/** 把服务端「已完成」记录转成保险箱页通用记录。 */
fun vaultRecordFromServer(t: VaultServerTransfer): VaultTransferRecord = VaultTransferRecord(
    id = "srv_" + t.id.ifBlank { t.name + "_" + t.timeSeconds },
    name = t.name,
    size = t.size,
    done = t.size,
    state = VaultTransferState.DONE,
    direction = vaultServerDirection(t.kind),
    createdAt = t.timeSeconds * 1000L,
)

/** 把本地 TransferStore 下载项转成通用记录,统一渲染。 */
fun vaultRecordFromDownload(item: TransferStore.Item): VaultTransferRecord = VaultTransferRecord(
    id = item.id,
    name = item.fileName.ifBlank { item.title },
    size = item.total,
    done = item.done,
    state = when (item.state) {
        TransferStore.ST_DONE -> VaultTransferState.DONE
        TransferStore.ST_FAILED -> VaultTransferState.FAILED
        TransferStore.ST_CANCELLED -> VaultTransferState.CANCELLED
        TransferStore.ST_PAUSED -> VaultTransferState.PAUSED
        TransferStore.ST_QUEUED, TransferStore.ST_RUNNING -> VaultTransferState.RUNNING
        else -> VaultTransferState.RUNNING
    },
    direction = VaultTransferDirection.DOWNLOAD,
    error = item.error,
    createdAt = item.createdAt,
)

private const val DEDUPE_WINDOW_MS = 120_000L

/** 两条记录是否指向同一次传输:同名同大小,且时间接近。 */
private fun sameTransfer(a: VaultTransferRecord, b: VaultTransferRecord): Boolean {
    if (a.name != b.name || (a.size > 0 && b.size > 0 && a.size != b.size)) return false
    if (a.createdAt <= 0 || b.createdAt <= 0) return true
    return kotlin.math.abs(a.createdAt - b.createdAt) <= DEDUPE_WINDOW_MS
}

/**
 * 合并「本地进行中 + 服务端已完成」。
 * - 本地仍在进行/暂停/失败的记录始终保留(服务端还没有结果,或结果未知)。
 * - 本地已完成的记录若服务端已有对应记录则让位,避免重复显示。
 * - 服务端记录若本地已有(含正在跑的同一文件)则不再追加。
 * 服务端请求失败时调用方传空列表,本函数自然退化为纯本地视图。
 */
fun mergeVaultTransferRecords(
    localUploads: List<VaultTransferRecord>,
    localDownloads: List<TransferStore.Item>,
    server: List<VaultServerTransfer>,
): List<VaultTransferRecord> {
    val localAll = localUploads + localDownloads.map(::vaultRecordFromDownload)
    val serverRecords = server.map(::vaultRecordFromServer)
    val out = localAll.filter { rec ->
        rec.state != VaultTransferState.DONE || serverRecords.none { sameTransfer(rec, it) }
    }.toMutableList()
    for (srv in serverRecords) {
        // 本地已完成项被服务端版本替代;本地仍有进行中的同名任务则不重复追加。
        val matches = localAll.filter { sameTransfer(it, srv) }
        if (matches.isEmpty() || matches.all { it.state == VaultTransferState.DONE }) out.add(srv)
    }
    return out.sortedByDescending { it.createdAt }
}
