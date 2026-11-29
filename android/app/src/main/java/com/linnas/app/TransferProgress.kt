package com.linnas.app

/**
 * 传输进度的纯 Kotlin 工具与保险箱传输记录模型。
 *
 * 为什么单独抽出来:进度百分比、"要不要回调"的判定在上传、下载、保险箱三处都要用,
 * 散落在各文件里既容易算出不一致的百分比,也没法单测。这里全部做成不依赖 Android
 * 的顶层函数 / 普通类,`android/app/src/test/` 下可以直接跑 JUnit。
 */

/**
 * 已完成字节占总字节的百分比。
 *
 * 总大小未知(0 或负数)时返回 0 而不是抛异常:服务端有时拿不到 Content-Length
 * (例如流式转码),这时进度条应该显示"未知"而不是乱跳。
 */
fun progressPercent(done: Long, total: Long): Int {
    if (total <= 0) return 0
    if (done <= 0) return 0
    val pct = (done.toDouble() / total * 100).toInt()
    return pct.coerceIn(0, 100)
}

/**
 * 进度回调节流器。
 *
 * 为什么需要:分块上传一块就是 5 MiB,只在块结束回调会让进度条"整块跳一下";
 * 改成按读到的字节回调之后,一次上传会产生上万次回调,直接刷 UI 会卡。
 * 判定用「距上次 ≥ minBytes」**或**「距上次 ≥ minMs」:
 *  - 高速局域网下按字节放行,避免每 100ms 回调几十次;
 *  - 慢速网络下字节涨得慢,但仍要定期放行,否则进度条看起来像卡死了。
 */
class ProgressThrottle(
    private val minBytes: Long = DEFAULT_MIN_BYTES,
    private val minMs: Long = DEFAULT_MIN_MS,
) {
    private var lastAt = 0L
    private var lastBytes = Long.MIN_VALUE

    /** 首次调用总是放行,之后按字节/时间阈值判断。 */
    fun shouldReport(nowMs: Long, bytes: Long): Boolean {
        if (lastBytes == Long.MIN_VALUE) {
            lastAt = nowMs
            lastBytes = bytes
            return true
        }
        // 字节数没有前进(重复回调 / 重试回到起点)就不必再报一次
        if (bytes <= lastBytes) return false
        if (bytes - lastBytes >= minBytes || nowMs - lastAt >= minMs) {
            lastAt = nowMs
            lastBytes = bytes
            return true
        }
        return false
    }

    fun reset() {
        lastAt = 0L
        lastBytes = Long.MIN_VALUE
    }

    companion object {
        /** 每 256KB 至少报一次。 */
        const val DEFAULT_MIN_BYTES = 256L * 1024

        /** 每 100ms 至少报一次。 */
        const val DEFAULT_MIN_MS = 100L
    }
}

/**
 * 普通「传输」页能看到的记录:过滤掉保险箱任务。
 *
 * 为什么必须在展示层过滤而不是不记录:保险箱上传/下载要复用 TransferStore 的
 * 进度与状态机(见 TransferService),但文件名属于隐私,绝不能出现在通用传输页里。
 */
fun normalTransferItems(items: List<TransferStore.Item>): List<TransferStore.Item> =
    items.filter { !isVaultTransferKind(it.kind) }

/** 保险箱页自己的传输记录(上传 + 下载)。 */
fun vaultTransferItems(items: List<TransferStore.Item>): List<TransferStore.Item> =
    items.filter { isVaultTransferKind(it.kind) }

/** 是否是保险箱类任务(上传或下载)。 */
fun isVaultTransferKind(kind: String): Boolean =
    kind == TransferStore.KIND_VAULT || kind == TransferStore.KIND_VAULT_UPLOAD

// ---------- 保险箱传输记录(纯 Kotlin,可单测) ----------

/** 保险箱传输记录的状态。 */
object VaultTransferState {
    const val RUNNING = "running"
    const val DONE = "done"
    const val FAILED = "failed"
    const val PAUSED = "paused"
    const val CANCELLED = "cancelled"
}

/** 保险箱传输记录的方向。 */
object VaultTransferDirection {
    const val UPLOAD = "upload"
    const val DOWNLOAD = "download"
}

/**
 * 保险箱里的一条传输记录(上传或下载)。
 *
 * 为什么单独定义而不直接用 TransferStore.Item:上传没有 URL、下载才有,
 * 而且上传进度是在 VaultActivity 里直接产生的,不经过 TransferService,
 * 需要一个两边都能用的最小模型。
 */
data class VaultTransferRecord(
    val id: String,
    val name: String,
    val size: Long,
    val done: Long,
    val state: String,
    val direction: String,
    val error: String = "",
    val createdAt: Long = 0L,
) {
    /** 进度百分比(0~100)。 */
    val percent: Int get() = progressPercent(done, size)

    /** 是否还在跑(未结束)。 */
    val active: Boolean
        get() = state == VaultTransferState.RUNNING || state == VaultTransferState.PAUSED

    /** 状态文字(与传输页 item_transfer 里的措辞保持一致)。 */
    fun stateText(speed: String = ""): String = when (state) {
        VaultTransferState.DONE -> "已完成"
        VaultTransferState.FAILED -> if (error.isBlank()) "失败" else "失败:$error"
        VaultTransferState.PAUSED -> "已暂停 $percent%"
        VaultTransferState.CANCELLED -> "已取消"
        else -> if (direction == VaultTransferDirection.UPLOAD) "上传中 $percent%" else "下载中 $percent%" +
            if (speed.isBlank()) "" else " · $speed"
    }
}

/**
 * 保险箱传输记录的内存表。
 *
 * 为什么是内存表而不是写盘:上传是瞬时任务,进程重启后本来就该消失;
 * 下载记录由 TransferStore 持久化(见 VaultActivity.vaultDownloadRows),
 * 两边在渲染时合并。所有方法都加锁:上传进度回调发生在 OkHttp 线程上,
 * 而界面在主线程读,不加锁会 ConcurrentModificationException。
 */
class VaultTransferRecords {
    private val lock = Any()
    private val items = LinkedHashMap<String, VaultTransferRecord>()

    /** 新增一条记录,返回它。 */
    fun add(
        id: String,
        name: String,
        size: Long,
        direction: String,
        createdAt: Long = 0L,
    ): VaultTransferRecord {
        val rec = VaultTransferRecord(
            id = id, name = name, size = size, done = 0L,
            state = VaultTransferState.RUNNING, direction = direction, createdAt = createdAt,
        )
        synchronized(lock) { items[id] = rec }
        return rec
    }

    /** 更新进度;已结束的记录不再被改写。 */
    fun progress(id: String, done: Long) {
        synchronized(lock) {
            val cur = items[id] ?: return
            if (!cur.active) return
            items[id] = cur.copy(done = done.coerceAtLeast(0L))
        }
    }

    /** 标记完成。 */
    fun finish(id: String) = setState(id, VaultTransferState.DONE)

    /** 标记失败。 */
    fun fail(id: String, error: String) {
        synchronized(lock) {
            val cur = items[id] ?: return
            items[id] = cur.copy(state = VaultTransferState.FAILED, error = error)
        }
    }

    /** 标记取消。 */
    fun cancel(id: String) = setState(id, VaultTransferState.CANCELLED)

    /** 该记录是否已被取消(上传回调据此中断请求)。 */
    fun isCancelled(id: String): Boolean = synchronized(lock) {
        items[id]?.state == VaultTransferState.CANCELLED
    }

    /** 移除一条记录。 */
    fun remove(id: String) {
        synchronized(lock) { items.remove(id) }
    }

    /** 清掉已完成 / 已取消 / 已失败的记录。 */
    fun clearFinished() {
        synchronized(lock) {
            val it = items.entries.iterator()
            while (it.hasNext()) {
                val rec = it.next().value
                if (rec.state == VaultTransferState.DONE ||
                    rec.state == VaultTransferState.CANCELLED ||
                    rec.state == VaultTransferState.FAILED
                ) {
                    it.remove()
                }
            }
        }
    }

    /** 记录列表(新的在前)。 */
    fun list(): List<VaultTransferRecord> = synchronized(lock) {
        items.values.sortedByDescending { it.createdAt }
    }

    /** 是否还有进行中的记录。 */
    fun hasActive(): Boolean = synchronized(lock) {
        items.values.any { it.active }
    }

    private fun setState(id: String, state: String) {
        synchronized(lock) {
            val cur = items[id] ?: return
            items[id] = cur.copy(state = state)
        }
    }
}
