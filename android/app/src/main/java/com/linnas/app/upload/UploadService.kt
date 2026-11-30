package com.linnas.app.upload

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.linnas.app.LinNasClient
import com.linnas.app.Prefs
import kotlinx.coroutines.*

/**
 * 前台服务:上传队列,支持单任务暂停 / 继续 / 取消 / 重试。
 * 文件之间最多 MAX_PARALLEL 个并行(单文件内分片仍按顺序,便于服务端续传),
 * 避免一串小文件把整体时间拖长。
 * 通过 startUpload(context, uri, displayName, size, vpathDir) 入队。
 */
class UploadService : Service() {

    companion object {
        const val CHANNEL_ID = "upload"
        const val NOTIF_ID = 100

        const val ST_QUEUED = "排队中"
        const val ST_RUNNING = "上传中"
        const val ST_DONE = "完成"
        const val ST_PAUSED = "已暂停"
        const val ST_CANCELLED = "已取消"

        /** 文件之间并行上传数;单文件分片仍串行,保证服务端 offset 续传。 */
        private const val MAX_PARALLEL = 4

        /** 设置页「上传限速」的两个偏好键。 */
        const val PREF_LIMIT_ON = "upload_limit_enabled"
        const val PREF_LIMIT_KBPS = "upload_limit_kbps"

        /** 当前上传限速(字节/秒);0 = 不限速(默认)。 */
        fun limitBytesPerSec(): Long {
            if (!Prefs.getBool(PREF_LIMIT_ON, false)) return 0
            val kbps = Prefs.get(PREF_LIMIT_KBPS, "0").toLongOrNull() ?: 0
            return if (kbps > 0) kbps * 1024 else 0
        }

        /** 正在上传的文件数:多个文件并行时用于分摊总速率。 */
        fun activeUploads(): Int = progress.values.count { it.state == ST_RUNNING }

        private val queue = java.util.concurrent.ConcurrentLinkedQueue<Task>()
        val progress = java.util.concurrent.ConcurrentHashMap<String, Task>()

        /** 上传任务列表的持久化键:进程被杀/重启后仍能在「传输」页看到并继续。 */
        private const val PREF_TASKS = "upload_tasks_v1"
        @Volatile private var lastPersist = 0L

        class Task(
            val uri: Uri,
            val name: String,
            val size: Long,
            val dir: String,
        ) {
            @Volatile var sent: Long = 0
            @Volatile var state: String = ST_QUEUED
            @Volatile var ctrl: LinNasClient.UploadControl? = null
        }

        /** 把当前任务快照写入本地(默认 1 秒节流,状态变化时强制写)。 */
        private fun persist(force: Boolean = false) {
            val now = System.currentTimeMillis()
            if (!force && now - lastPersist < 1000) return
            lastPersist = now
            val arr = org.json.JSONArray()
            progress.values.forEach { t ->
                arr.put(
                    org.json.JSONObject()
                        .put("uri", t.uri.toString())
                        .put("name", t.name)
                        .put("size", t.size)
                        .put("dir", t.dir)
                        .put("sent", t.sent)
                        .put("state", t.state)
                        .put("updatedAt", now)
                )
            }
            Prefs.set(PREF_TASKS, arr.toString())
        }

        /**
         * App 启动时恢复上次未完成的上传:正在上传 / 排队中的恢复为「已暂停」,
         * 用户可在传输页点「继续」从服务端已收字节续传;完成和已取消的丢弃。
         */
        fun restore() {
            if (progress.isNotEmpty()) return
            val raw = Prefs.get(PREF_TASKS, "")
            if (raw.isBlank()) return
            runCatching {
                val arr = org.json.JSONArray(raw)
                for (i in 0 until arr.length()) {
                    val o = arr.optJSONObject(i) ?: continue
                    val state = o.optString("state")
                    if (state == ST_DONE || state == ST_CANCELLED) continue
                    val t = Task(
                        Uri.parse(o.optString("uri")),
                        o.optString("name"),
                        o.optLong("size"),
                        o.optString("dir"),
                    )
                    t.sent = o.optLong("sent")
                    t.state = if (state == ST_RUNNING || state == ST_QUEUED) ST_PAUSED else state
                    progress[t.name] = t
                }
            }
        }

        fun startUpload(ctx: Context, uri: Uri, name: String, size: Long, dir: String) {
            val task = Task(uri, name, size, dir)
            queue.add(task)
            progress[name] = task
            persist(force = true)
            kick(ctx)
        }

        /** 暂停:进行中的在当前分块后停下(保留服务端 .part,可续传);排队中的直接移出队列。 */
        fun pause(ctx: Context, name: String) {
            val t = progress[name] ?: return
            if (t.state == ST_DONE || t.state == ST_CANCELLED || t.state == ST_PAUSED) return
            val wasQueued = queue.remove(t)
            t.state = ST_PAUSED
            if (!wasQueued) t.ctrl?.paused = true
            persist(force = true)
        }

        /** 继续 / 重试:重新入队;upload() 按服务端已收字节续传。 */
        fun resume(ctx: Context, name: String) {
            val t = progress[name] ?: return
            if (t.state != ST_PAUSED && !t.state.startsWith("失败")) return
            t.ctrl?.paused = false
            t.ctrl = null
            t.state = ST_QUEUED
            queue.add(t)
            persist(force = true)
            kick(ctx)
        }

        /** 取消:中断当前分块并删除服务端未完成分片。 */
        fun cancel(ctx: Context, name: String) {
            val t = progress[name] ?: return
            if (t.state == ST_DONE || t.state == ST_CANCELLED) return
            queue.remove(t)
            t.state = ST_CANCELLED
            t.ctrl?.cancelled = true
            persist(force = true)
        }

        /** 清掉已完成/已取消的记录。 */
        fun clearFinished() {
            progress.entries.removeAll { it.value.state == ST_DONE || it.value.state == ST_CANCELLED }
            queue.removeAll { it.state == ST_DONE || it.state == ST_CANCELLED }
            persist(force = true)
        }

        private fun kick(ctx: Context) {
            val intent = Intent(ctx, UploadService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent)
            } else {
                ctx.startService(intent)
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var running = false

    /** 正在上传的文件数;调度循环据此判断「队列空但仍有任务在跑」。 */
    private val active = java.util.concurrent.atomic.AtomicInteger(0)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        Prefs.init(this)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "上传", NotificationManager.IMPORTANCE_LOW))
            startForeground(NOTIF_ID, buildNotification("上传服务运行中", 0, 0))
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!running) {
            running = true
            scope.launch { runQueue() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private suspend fun runQueue() = supervisorScope {
        val client = LinNasClient()
        val slots = kotlinx.coroutines.sync.Semaphore(MAX_PARALLEL)
        while (true) {
            val task = queue.poll()
            if (task == null) {
                // 队列空:等正在上传的任务结束;期间有新任务入队则继续调度。
                if (active.get() == 0) {
                    if (queue.isEmpty()) break
                    continue
                }
                delay(200)
                continue
            }
            if (task.state == ST_CANCELLED) continue
            slots.acquire()
            active.incrementAndGet()
            launch {
                try {
                    uploadTask(client, task)
                } finally {
                    active.decrementAndGet()
                    slots.release()
                }
            }
        }
        running = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        stopSelf()
    }

    /** 上传一个文件(单文件内分片串行,交给 client.upload 处理续传)。 */
    private suspend fun uploadTask(client: LinNasClient, task: Task) {
        if (task.state == ST_CANCELLED) return
        task.state = ST_RUNNING
        val ctrl = LinNasClient.UploadControl()
        task.ctrl = ctrl
        updateNotification(task)
        try {
            val factory = {
                contentResolver.openInputStream(task.uri)
                    ?: throw java.io.IOException("无法打开文件")
            }
            client.upload(factory, task.size, task.name, task.dir, { sent ->
                task.sent = sent
                persist() // 1 秒节流,避免频繁写盘
                updateNotification(task)
            }, ctrl, rateLimit = {
                // 多个文件并行时共享同一个总速率,避免「4 路 × 设定值」实际超速。
                val total = limitBytesPerSec()
                if (total <= 0) 0L else maxOf(1L, total / maxOf(1, activeUploads()))
            })
            task.sent = task.size
            task.state = ST_DONE
        } catch (e: LinNasClient.UploadInterrupted) {
            if (e.cancelled) {
                ctrl.uploadId?.let { id -> runCatching { client.abortUpload(id) } }
                task.state = ST_CANCELLED
            } else {
                task.state = ST_PAUSED
            }
        } catch (e: Exception) {
            if (task.state == ST_CANCELLED) {
                ctrl.uploadId?.let { id -> runCatching { client.abortUpload(id) } }
            } else {
                task.state = "失败: ${e.message ?: e.javaClass.simpleName}"
            }
        }
        task.ctrl = null
        persist(force = true)
        updateNotification(task)
    }

    private fun buildNotification(title: String, progressPct: Int, size: Long): Notification =
        NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setProgress(100, progressPct, size == 0L)
            .setOngoing(true)
            .build()

    private fun updateNotification(task: Task) {
        val nm = getSystemService(NotificationManager::class.java)
        val pct = if (task.size > 0) ((task.sent * 100) / task.size).toInt() else 0
        nm.notify(NOTIF_ID, buildNotification(
            when {
                task.state == ST_DONE -> "已上传 ${task.name}"
                task.state.startsWith("失败") -> task.state
                task.state == ST_PAUSED -> "已暂停 ${task.name}"
                task.state == ST_CANCELLED -> "已取消 ${task.name}"
                else -> "上传中 ${task.name}"
            }, pct, task.size))
    }
}
