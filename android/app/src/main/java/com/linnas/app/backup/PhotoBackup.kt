package com.linnas.app.backup

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.linnas.app.LinNasClient
import com.linnas.app.Prefs
import com.linnas.app.ServerConfig
import java.util.concurrent.TimeUnit

/** 相册自动备份(M4)。配置存 SharedPreferences。 */
object BackupConfig {
    private fun sp(ctx: Context) = ctx.getSharedPreferences("linnas_backup", Context.MODE_PRIVATE)

    fun enabled(ctx: Context) = sp(ctx).getBoolean("enabled", false)
    fun setEnabled(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("enabled", v).apply()

    fun targetDir(ctx: Context) = sp(ctx).getString("dir", "/lib1/手机备份") ?: "/lib1/手机备份"
    fun setTargetDir(ctx: Context, v: String) = sp(ctx).edit().putString("dir", v).apply()

    /** 规范化备份目录:以 / 开头、去除尾随 / 与多余 ..;空串回退默认。 */
    fun normalizeDir(dir: String): String {
        var d = dir.trim().replace('\\', '/')
        if (d.isEmpty()) return "/lib1/手机备份"
        if (!d.startsWith("/")) d = "/" + d
        while (d.length > 1 && d.endsWith("/")) d = d.dropLast(1)
        val parts = d.split("/").filter { it.isNotBlank() && it != "." }
        val out = mutableListOf<String>()
        for (p in parts) {
            when (p) {
                ".." -> if (out.isNotEmpty()) out.removeAt(out.size - 1)
                else -> out.add(p)
            }
        }
        return "/" + out.joinToString("/")
    }

    fun wifiOnly(ctx: Context) = sp(ctx).getBoolean("wifi_only", true)
    fun setWifiOnly(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("wifi_only", v).apply()

    /** 上次成功备份的媒体 DATE_ADDED(秒)。 */
    fun lastTs(ctx: Context) = sp(ctx).getLong("last_ts", 0L)
    fun setLastTs(ctx: Context, v: Long) = sp(ctx).edit().putLong("last_ts", v).apply()

    fun lastResult(ctx: Context) = sp(ctx).getString("last_result", "尚未备份") ?: "尚未备份"
    fun setLastResult(ctx: Context, v: String) = sp(ctx).edit().putString("last_result", v).apply()

    fun uploadedCount(ctx: Context) = sp(ctx).getInt("count", 0)
    fun addUploaded(ctx: Context, n: Int) =
        sp(ctx).edit().putInt("count", uploadedCount(ctx) + n).apply()

    // ---- v1.8.0 逐文件去重:记录已上传文件的指纹,避免重复备份 ----
    private const val K_UPLOADED = "uploaded_keys"
    private const val K_DIR_AT_LAST = "dir_at_last"

    /** 已备份文件指纹集合(名称|大小|创建时间)。 */
    fun uploadedKeys(ctx: Context): MutableSet<String> =
        HashSet(sp(ctx).getStringSet(K_UPLOADED, emptySet()) ?: emptySet())

    fun isUploaded(ctx: Context, key: String): Boolean = uploadedKeys(ctx).contains(key)

    fun markUploaded(ctx: Context, key: String) {
        val set = uploadedKeys(ctx)
        set.add(key)
        sp(ctx).edit().putStringSet(K_UPLOADED, set).apply()
    }

    fun uploadedKeyCount(ctx: Context): Int = uploadedKeys(ctx).size

    fun uploadedNames(ctx: Context): List<String> =
        uploadedKeys(ctx).map { it.substringBefore('|') }.distinct().sorted()

    fun clearUploaded(ctx: Context) = sp(ctx).edit().remove(K_UPLOADED).apply()

    /** 从服务端恢复的指纹合并进本地,不清空本机已有记录。 */
    fun mergeUploaded(ctx: Context, keys: Collection<String>) {
        if (keys.isEmpty()) return
        val set = uploadedKeys(ctx)
        set.addAll(keys)
        sp(ctx).edit().putStringSet(K_UPLOADED, set).apply()
    }

    fun dirAtLast(ctx: Context) = sp(ctx).getString(K_DIR_AT_LAST, "") ?: ""
    fun setDirAtLast(ctx: Context, v: String) = sp(ctx).edit().putString(K_DIR_AT_LAST, v).apply()
}

/** 调度器。 */
object PhotoBackupScheduler {
    private const val WORK = "photo_backup_periodic"

    private fun constraints(ctx: Context) = Constraints.Builder()
        .setRequiredNetworkType(
            if (BackupConfig.wifiOnly(ctx)) NetworkType.UNMETERED else NetworkType.CONNECTED
        )
        .build()

    fun schedule(ctx: Context) {
        val req = PeriodicWorkRequestBuilder<PhotoBackupWorker>(6, TimeUnit.HOURS)
            .setConstraints(constraints(ctx))
            .build()
        WorkManager.getInstance(ctx)
            .enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    fun cancel(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
    }

    fun runNow(ctx: Context) {
        val req = OneTimeWorkRequestBuilder<PhotoBackupWorker>()
            .setConstraints(constraints(ctx))
            .build()
        WorkManager.getInstance(ctx).enqueue(req)
    }
}

/** 扫描 MediaStore 中新增的照片/视频并上传。 */
class PhotoBackupWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {

    private data class MediaItem(
        val uri: Uri,
        val displayName: String,
        val size: Long,
        val dateAdded: Long,
    ) {
        /** 去重指纹:同名同大小同创建时间视为同一张。 */
        val key: String get() = "$displayName|$size|$dateAdded"
    }

    override fun doWork(): Result {
        val ctx = applicationContext
        Prefs.init(ctx)
        if (!BackupConfig.enabled(ctx)) return Result.success()
        if (ServerConfig.baseUrl.isBlank()) {
            BackupConfig.setLastResult(ctx, "未连接服务器")
            return Result.success()
        }

        val client = LinNasClient()
        var dir = BackupConfig.normalizeDir(BackupConfig.targetDir(ctx))

        // 先从服务端恢复备份偏好:重装/清数据后目录不再退回默认,指纹也不会丢。
        val remote = runCatching { client.backupPrefs() }.getOrNull()
        if (remote != null) {
            if (remote.dir.isNotBlank()) dir = BackupConfig.normalizeDir(remote.dir)
            if (remote.keys.isNotEmpty()) BackupConfig.mergeUploaded(ctx, remote.keys)
            if (remote.lastTs > BackupConfig.lastTs(ctx)) BackupConfig.setLastTs(ctx, remote.lastTs)
        }
        BackupConfig.setTargetDir(ctx, dir)

        // 只有本机明确记录过旧目录且确实变化时才清空指纹;
        // 首次安装(dirAtLast 为空)时保留刚从服务端恢复的指纹。
        val lastDir = BackupConfig.dirAtLast(ctx)
        if (lastDir.isNotEmpty() && lastDir != dir) {
            BackupConfig.clearUploaded(ctx)
            runCatching { client.backupSave(dir = dir, clearKeys = true) }
        } else {
            runCatching { client.backupSave(dir = dir) }
        }
        BackupConfig.setDirAtLast(ctx, dir)

        // 确保目标目录存在(已存在会报错,忽略)
        try { client.mkdir(dir) } catch (_: Exception) { }

        val limit = 100
        var lastTs = BackupConfig.lastTs(ctx)
        val items = queryNewMedia(ctx, lastTs, limit)
        if (items.isEmpty()) {
            BackupConfig.setLastResult(ctx, "无新增照片/视频")
            return Result.success()
        }

        // 目标目录已有同名同大小文件 → 直接跳过。
        // 即使本机指纹因重装/清数据丢失,也不会把同一批照片再传一遍。
        val existing = runCatching {
            client.ls(dir).entries.filter { !it.isDir }.associate { it.name to it.size }
        }.getOrDefault(emptyMap())

        // 根层未命中时,再查服务端索引:备份目录任意子目录已有同名同大小文件也跳过。
        // 用户把照片整理进 backup/other/ 后,根层判断会失效,这里避免又备份一份。
        val deepExisting = HashSet<String>() // "名称|大小"
        val pending = items.filter { it.size > 0 && existing[it.displayName] != it.size }
        for (chunk in pending.chunked(200)) {
            val flags = runCatching {
                client.backupExists(dir, chunk.map { it.displayName to it.size })
            }.getOrDefault(emptyList())
            chunk.forEachIndexed { i, item ->
                if (flags.getOrElse(i) { false }) deepExisting.add("${item.displayName}|${item.size}")
            }
        }

        var uploaded = 0
        var skipped = 0
        var failed = 0
        val newKeys = mutableListOf<String>()
        for (item in items) {
            // 已备份过的直接跳过,不重复上传
            if (BackupConfig.isUploaded(ctx, item.key)) {
                lastTs = maxOf(lastTs, item.dateAdded)
                BackupConfig.setLastTs(ctx, lastTs)
                continue
            }
            try {
                // 有些 provider 的 SIZE 为空/0,用文件描述符补一个准确大小
                var size = item.size
                if (size <= 0) {
                    size = ctx.contentResolver.openAssetFileDescriptor(item.uri, "r")
                        ?.use { it.length } ?: -1L
                }
                if (size <= 0) {
                    failed++
                    lastTs = maxOf(lastTs, item.dateAdded)
                    BackupConfig.setLastTs(ctx, lastTs)
                    continue
                }
                if (existing[item.displayName] == size ||
                    deepExisting.contains("${item.displayName}|$size")
                ) {
                    BackupConfig.markUploaded(ctx, item.key)
                    newKeys += item.key
                    skipped++
                    lastTs = maxOf(lastTs, item.dateAdded)
                    continue
                }
                val factory = {
                    ctx.contentResolver.openInputStream(item.uri)
                        ?: throw java.io.IOException("无法读取 ${item.displayName}")
                }
                client.upload(factory, size, item.displayName, dir)
                BackupConfig.markUploaded(ctx, item.key)
                newKeys += item.key
                uploaded++
                lastTs = maxOf(lastTs, item.dateAdded)
                BackupConfig.setLastTs(ctx, lastTs) // 逐条前移,避免失败重传
                // 增量上报指纹到服务端,重装/换机后可从服务端恢复,避免整库重传。
                runCatching { client.backupSave(addKeys = listOf(item.key), lastTs = lastTs) }
            } catch (e: Exception) {
                failed++
                break // 出错就停,下次从 lastTs 续
            }
        }
        BackupConfig.setLastTs(ctx, lastTs)
        if (uploaded > 0) BackupConfig.addUploaded(ctx, uploaded)
        // 新指纹与游标回写服务端,重装 App 后可直接续跑。
        runCatching { client.backupSave(addKeys = newKeys, lastTs = lastTs) }
        BackupConfig.setLastResult(
            ctx,
            "本次上传 %d 张,跳过 %d 张,失败 %d 张,已记录 %d 个文件(%s)".format(
                uploaded, skipped, failed, BackupConfig.uploadedKeyCount(ctx),
                java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.getDefault())
                    .format(java.util.Date())
            )
        )
        return if (failed > 0) Result.retry() else Result.success()
    }

    private fun queryNewMedia(ctx: Context, sinceSec: Long, limit: Int): List<MediaItem> {
        val out = mutableListOf<MediaItem>()
        val collections = listOf(
            MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
        )
        for (col in collections) {
            val projection = arrayOf(
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_ADDED,
            )
            val selection = "${MediaStore.MediaColumns.DATE_ADDED} >= ?"
            val args = arrayOf(sinceSec.toString())
            val sort = "${MediaStore.MediaColumns.DATE_ADDED} ASC"
            try {
                ctx.contentResolver.query(col, projection, selection, args, sort)?.use { c ->
                    while (c.moveToNext()) {
                        val id = c.getLong(0)
                        val name = c.getString(1) ?: "media_$id"
                        val size = c.getLong(2)
                        val ts = c.getLong(3)
                        out.add(MediaItem(ContentUris.withAppendedId(col, id), name, size, ts))
                    }
                }
            } catch (_: Exception) { /* 权限缺失等,跳过 */ }
        }
        return out.sortedBy { it.dateAdded }.take(limit)
    }
}
