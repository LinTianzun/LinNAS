package com.linnas.app.space

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.linnas.app.LinNasClient
import com.linnas.app.Prefs
import com.linnas.app.ServerConfig
import com.linnas.app.SpaceActivity
import com.linnas.app.SpaceMessage
import java.util.concurrent.TimeUnit

/**
 * 对话空间后台通知配置(默认开启)。
 * 游标与账号绑定放在独立 SharedPreferences,退出登录 / 切换账号时由调用方重置。
 */
object SpaceNotifyConfig {
    private const val SP = "linnas_space_notify"
    private const val K_ENABLED = "enabled"
    private const val K_CURSOR = "cursor"
    private const val K_ACCOUNT = "account"

    private fun sp(ctx: Context) = ctx.getSharedPreferences(SP, Context.MODE_PRIVATE)

    fun enabled(ctx: Context): Boolean = sp(ctx).getBoolean(K_ENABLED, true)
    fun setEnabled(ctx: Context, value: Boolean) = sp(ctx).edit().putBoolean(K_ENABLED, value).apply()

    /** 最后一次已经通知过的消息 seq。 */
    fun cursor(ctx: Context): Long = sp(ctx).getLong(K_CURSOR, 0L)
    fun setCursor(ctx: Context, value: Long) = sp(ctx).edit().putLong(K_CURSOR, value).apply()

    fun account(ctx: Context): String = sp(ctx).getString(K_ACCOUNT, "") ?: ""
    fun setAccount(ctx: Context, value: String) = sp(ctx).edit().putString(K_ACCOUNT, value).apply()

    /** 退出登录 / 切换账号:清空游标与账号绑定。 */
    fun reset(ctx: Context) {
        sp(ctx).edit().remove(K_CURSOR).remove(K_ACCOUNT).apply()
    }
}

/**
 * WorkManager 周期检查。系统限制周期任务最短 15 分钟,因此这里不启动常驻前台服务,
 * 只做「锁屏 / 后台」的聚合提醒;前台仍由 SpaceActivity 的 SSE / 轮询实时更新。
 */
object SpaceNotifyScheduler {
    private const val WORK = "space_notify_periodic"

    fun schedule(ctx: Context) {
        if (!SpaceNotifyConfig.enabled(ctx)) {
            cancel(ctx)
            return
        }
        val req = PeriodicWorkRequestBuilder<SpaceNotifyWorker>(15, TimeUnit.MINUTES)
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .build()
        WorkManager.getInstance(ctx)
            .enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.UPDATE, req)
    }

    fun cancel(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
    }
}

/** Android 13+ 通知运行时权限:进入对话空间或设置页时按需申请一次。 */
object SpaceNotifyPermission {
    private const val REQUEST_CODE = 4217
    @Volatile private var requested = false

    fun requestIfNeeded(activity: android.app.Activity) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted || requested) return
        requested = true
        activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_CODE)
    }
}

/** 读取已保存的服务器地址与令牌,拉取增量消息并聚合为一条低优先级通知。 */
class SpaceNotifyWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {

    companion object {
        private const val CHANNEL_ID = "space_messages"
        private const val NOTIFICATION_ID = 4201
    }

    override fun doWork(): Result {
        val ctx = applicationContext
        Prefs.init(ctx)
        if (!SpaceNotifyConfig.enabled(ctx)) return Result.success()

        val meta = Prefs.sessionMeta() ?: return Result.success()
        val token = meta[0]
        val user = meta[1]
        val baseUrl = meta[3]
        if (token.isBlank() || baseUrl.isBlank()) return Result.success()

        // Worker 可能运行在新进程:把保存的会话注入全局配置,复用统一客户端。
        ServerConfig.baseUrl = baseUrl
        ServerConfig.sessionToken = token

        val account = spaceNotifyAccountKey(baseUrl, user)
        val client = LinNasClient()
        val status = try {
            client.spaceStatus()
        } catch (_: Exception) {
            return Result.success()
        }
        // 首次绑定 / 切换账号时从当前已读位置开始,避免把历史消息全部推送一遍。
        var notifiedCursor = SpaceNotifyConfig.cursor(ctx)
        if (spaceNotifyNeedsReset(SpaceNotifyConfig.account(ctx), account)) {
            notifiedCursor = status.readSeq
            SpaceNotifyConfig.setCursor(ctx, notifiedCursor)
        }
        SpaceNotifyConfig.setAccount(ctx, account)
        if (!shouldFetchSpaceNotify(status, notifiedCursor)) {
            // 全部已读:把游标推进到最新,避免之后把已读消息再次算成「新消息」。
            if (status.unread <= 0 && status.latest > notifiedCursor) {
                SpaceNotifyConfig.setCursor(ctx, status.latest)
            }
            return Result.success()
        }

        val messages = try {
            client.spaceMessages(after = notifiedCursor, limit = 100).messages
        } catch (_: Exception) {
            return Result.success()
        }
        val incoming = incomingSpaceMessages(messages, Prefs.deviceId())
        if (incoming.isNotEmpty()) notify(ctx, incoming)
        SpaceNotifyConfig.setCursor(ctx, nextSpaceNotifyCursor(notifiedCursor, status, messages))
        return Result.success()
    }

    private fun notify(ctx: Context, incoming: List<SpaceMessage>) {
        if (!canNotify(ctx)) return
        val latest = incoming.maxByOrNull { it.seq } ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "对话空间", NotificationManager.IMPORTANCE_LOW),
            )
        }
        val open = Intent(ctx, SpaceActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val contentIntent = PendingIntent.getActivity(
            ctx,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val title = spaceNotifyTitle(incoming.size)
        val body = spaceNotifyBody(latest)
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(com.linnas.app.R.drawable.ic_chat)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            .build()
        NotificationManagerCompat.from(ctx).notify(NOTIFICATION_ID, notification)
    }

    private fun canNotify(ctx: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            NotificationManagerCompat.from(ctx).areNotificationsEnabled()
        }
}
