package com.linnas.app

/**
 * 构造上报给服务端的 User-Agent,便于「设备管理」识别 App 与机型。
 * 纯函数,不依赖 android.* 类,可在 JVM 单测中直接调用。
 *
 * 格式:LinNas-Android/<versionName> (<MODEL>; Android <release>)
 */
object DeviceUserAgent {
    const val PREFIX = "LinNas-Android/"

    fun build(versionName: String, model: String, androidRelease: String): String {
        val v = versionName.trim().ifEmpty { "unknown" }
        val m = model.trim().ifEmpty { "unknown-device" }
        val r = androidRelease.trim().ifEmpty { "unknown" }
        return "$PREFIX$v ($m; Android $r)"
    }

    /** 供两端对齐:从 UA 判断是否为 App(前端也用同样前缀识别)。 */
    fun isApp(ua: String): Boolean = ua.trim().startsWith(PREFIX, ignoreCase = true)
}
