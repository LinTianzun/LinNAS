package com.linnas.app

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Bundle
import coil.Coil
import com.linnas.app.space.SpaceNotifyScheduler
import com.linnas.app.upload.UploadService
import java.io.PrintWriter
import java.io.StringWriter

/** 全局崩溃捕获:把堆栈写到 crash.txt 并弹出可复制的错误页,方便定位闪退。 */
class LinNasApp : Application() {
    companion object {
        var instance: LinNasApp? = null
            private set
    }

    /** 当前处于「已启动」状态的 Activity 数量;归零表示整个 App 都不可见了。 */
    private var startedActivities = 0

    override fun onCreate() {
        instance = this
        super.onCreate()
        Prefs.init(applicationContext)
        LinNasHttp.init(applicationContext)
        LinNasHttp.imageLoader()?.let(Coil::setImageLoader)

        // 恢复上次未完成的上传(进程被杀/重启后,传输页仍能看到并继续)。
        UploadService.restore()

        // 对话空间后台通知(登录后由 LoginActivity 安排)。
        SpaceNotifyScheduler.schedule(applicationContext)

        // App 升级后保险箱重新解锁一次(升级算「重新开始」;不改设备标识与登录会话)。
        val code = runCatching {
            val info = packageManager.getPackageInfo(packageName, 0)
            if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else @Suppress("DEPRECATION") info.versionCode
        }.getOrDefault(0)
        val seen = Prefs.get("vault_last_version_code", "").toIntOrNull() ?: 0
        if (seen != 0 && code != 0 && seen != code) VaultSession.lock()
        if (code != 0) Prefs.set("vault_last_version_code", code.toString())

        // 「App 是否退出」判定:只有所有 Activity 都停止(开始归零)时才算退到后台。
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) {
                startedActivities++
                if (startedActivities == 1) VaultSession.onAppForeground()
            }

            override fun onActivityStopped(activity: Activity) {
                startedActivities = (startedActivities - 1).coerceAtLeast(0)
                if (startedActivities == 0) VaultSession.onAppBackground()
            }

            // 其余回调不需要处理,但必须全部实现:低版本系统在运行时校验接口完整性。
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })

        val prev = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                val sw = StringWriter()
                e.printStackTrace(PrintWriter(sw))
                val trace = sw.toString()
                val dir = getExternalFilesDir(null) ?: filesDir
                java.io.File(dir, "crash.txt").writeText("${System.currentTimeMillis()}\n$trace")
                startActivity(Intent(this, CrashActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                    putExtra("trace", trace.take(12000))
                })
            } catch (_: Throwable) { }
            prev?.uncaughtException(t, e)
        }
    }
}
