package com.linnas.app

import android.content.Intent
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 设备管理:设备列表 + 别名 / 禁止访问 / 踢下线。
 * 写操作(改名 / 禁止 / 踢下线 / 清空记录)仅管理员,与服务端 authorize 口径一致;
 * 非管理员只读查看列表,不显示会 403 的按钮。
 */
class DevicesActivity : ScreenScaffold() {

    private val canManage: Boolean
        get() = SettingsState.canAdmin(ServerConfig.multiUser, ServerConfig.sessionRole)

    override fun title() = "设备管理"

    override fun onCreateScreen() {
        addHeaderAction("告警") { startActivity(Intent(this, AlertsActivity::class.java)) }
        addHeaderAction("刷新") { load() }
        if (canManage) addHeaderAction("清空记录") { confirmClear() }
        load()
    }

    private fun load() {
        clearContent()
        addLoading()
        lifecycleScope.launch {
            val devices = try {
                withContext(Dispatchers.IO) { client.devices() }
            } catch (e: Exception) {
                clearContent()
                addEmptyState("读取失败", e.message ?: "无法获取设备列表")
                return@launch
            }
            val unread = try {
                withContext(Dispatchers.IO) { client.alerts().optInt("unread") }
            } catch (_: Exception) {
                0
            }
            val myIp = withContext(Dispatchers.IO) { localIpv4() }
            clearContent()

            addSectionHeader("概览")
            addIconRow(
                R.drawable.ic_devices,
                "设备列表",
                "共 ${devices.size} 台 · 在线 ${devices.count { it.online }} 台 · 已禁止 ${devices.count { it.blocked }} 台",
            )
            addIconRow(
                R.drawable.ic_history,
                "告警中心",
                if (unread > 0) "有 $unread 条未读告警" else "暂无未读告警",
                tintAttr = if (unread > 0) R.attr.lDanger else R.attr.lPrimary,
            ) { startActivity(Intent(this@DevicesActivity, AlertsActivity::class.java)) }

            addSectionHeader("已连接设备")
            if (devices.isEmpty()) {
                addEmptyState("暂无设备记录", "有客户端访问过服务器后,会在这里留下记录")
                return@launch
            }
            for (d in devices) {
                val isMe = !myIp.isNullOrBlank() && d.ip == myIp
                val (icon, platform) = devicePlatform(d.ua)
                val title = deviceLabel(d) + if (isMe) "(本机)" else ""
                val subtitle = buildString {
                    append(platform)
                    if (d.ip.isNotBlank()) append(" · ").append(d.ip)
                }
                val value = buildString {
                    if (d.blocked) append("已禁止")
                    else if (d.online) append("● 在线")
                    else append("最近 " + formatTs(d.last))
                }
                addIconRow(
                    icon,
                    title,
                    subtitle = subtitle,
                    value = value,
                    tintAttr = when {
                        d.blocked -> R.attr.lDanger
                        d.online -> R.attr.lPrimary
                        else -> R.attr.lTextDim
                    },
                ) { showDevice(d) }
            }
        }
    }

    /** 设备展示名:别名 > 客户端上报名称 > IP。 */
    private fun deviceLabel(d: Device): String =
        d.alias.ifBlank { d.name }.ifBlank { d.ip }

    private fun showDevice(d: Device) {
        val sheet = Sheet(this, deviceLabel(d))
        sheet.keyValue("IP", d.ip.ifBlank { "-" })
        sheet.keyValue("客户端", d.ua.ifBlank { "未知" })
        sheet.keyValue("首次访问", formatTs(d.first))
        sheet.keyValue("最近活跃", formatTs(d.last))
        sheet.keyValue("访问次数", d.count.toString())
        if (d.blocked) sheet.keyValue("状态", "已禁止访问")
        if (canManage) {
            sheet.input("设备别名(留空清除)", d.alias)
            sheet.primary("保存别名") {
                val alias = sheet.value()
                sheet.dismiss()
                runUpdate(d.id, alias, d.blocked, "已保存别名")
            }
            if (d.blocked) {
                sheet.tonal("解除禁止") {
                    sheet.dismiss()
                    runUpdate(d.id, d.alias, false, "已解除禁止")
                }
            } else {
                sheet.tonal("禁止访问") {
                    sheet.dismiss()
                    confirmBlock(d)
                }
            }
            sheet.danger("踢下线") {
                sheet.dismiss()
                confirmKick(d)
            }
        }
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    private fun runUpdate(id: String, alias: String, blocked: Boolean, okText: String) {
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.updateDevice(id, alias, blocked) }
                toast(okText)
                load()
            } catch (e: Exception) {
                toast("操作失败: ${e.message}")
            }
        }
    }

    private fun confirmBlock(d: Device) {
        val sheet = Sheet(this, "禁止该设备访问?", "被禁止的设备将无法再访问本服务器;可随时在此页解除。")
        sheet.danger("禁止访问") {
            sheet.dismiss()
            runUpdate(d.id, d.alias, true, "已禁止")
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun confirmKick(d: Device) {
        val sheet = Sheet(this, "踢下线?", "将注销该设备 IP 上的全部登录会话(不会影响本机当前会话)。")
        sheet.danger("踢下线") {
            sheet.dismiss()
            lifecycleScope.launch {
                try {
                    val n = withContext(Dispatchers.IO) { client.kickDevice(d.id) }
                    toast("已注销 $n 个会话")
                    load()
                } catch (e: Exception) {
                    toast("踢下线失败: ${e.message}")
                }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun confirmClear() {
        val sheet = Sheet(this, "清空设备记录?", "仅清除访问记录,不影响别名与禁止名单。")
        sheet.danger("清空") {
            sheet.dismiss()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.clearDevices() }
                    toast("已清空")
                    load()
                } catch (e: Exception) {
                    toast("清空失败: ${e.message}")
                }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    /** 本机局域网 IPv4(用于标「本机」);取不到返回 null。 */
    private fun localIpv4(): String? = try {
        java.net.NetworkInterface.getNetworkInterfaces().toList()
            .flatMap { it.inetAddresses.toList() }
            .firstOrNull { it is java.net.Inet4Address && !it.isLoopbackAddress }
            ?.hostAddress
    } catch (_: Exception) {
        null
    }

    /**
     * 按 UA 猜平台(仅展示用):Android 系 / 命令行脚本 / 桌面系统 / 未知。
     * 口径与旧版设置页设备弹窗一致。
     */
    private fun devicePlatform(ua: String): Pair<Int, String> {
        val s = ua.trim().lowercase()
        if (s.isEmpty()) return Pair(R.drawable.ic_device_unknown, "未知设备")
        val androidKw = listOf("android", "mobile", "okhttp", "dalvik")
        val desktopKw = listOf("windows", "macintosh", "linux", "x11", "desktop")
        val scriptKw = listOf("python", "curl", "wget", "go-http", "libwww", "java/")
        return when {
            androidKw.any { it in s } -> Pair(R.drawable.ic_device_phone, "Android 手机")
            scriptKw.any { it in s } -> Pair(R.drawable.ic_device_desktop, "命令行/脚本")
            desktopKw.any { it in s } -> Pair(R.drawable.ic_device_desktop, "桌面电脑")
            else -> Pair(R.drawable.ic_device_unknown, "未知设备")
        }
    }
}
