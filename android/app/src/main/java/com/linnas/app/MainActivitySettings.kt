package com.linnas.app

import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.InputType
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import androidx.lifecycle.lifecycleScope
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.textfield.TextInputEditText
import com.linnas.app.backup.BackupConfig
import com.linnas.app.backup.PhotoBackupScheduler
import com.linnas.app.space.SpaceNotifyConfig
import com.linnas.app.upload.UploadService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- 对话空间未读角标 ----------

/** 设置页「对话空间」入口角标:刷新未读数(宿主每 10 秒轮询)。 */
internal fun MainActivity.setSpaceUnread(unread: Long) {
    val badgeView = spaceBadge ?: return
    val badge = spaceUnreadBadge(unread)
    badgeView.text = badge
    badgeView.visibility = if (badge.isEmpty()) View.GONE else View.VISIBLE
}

// ---------- 备份 ----------

internal fun MainActivity.setupBackup() {
    swBackup.isChecked = BackupConfig.enabled(this)
    swWifi.isChecked = BackupConfig.wifiOnly(this)
    etBackupDir.setText(BackupConfig.targetDir(this))
    updateBackupStatus()
    // 备份目标目录:可直接在媒体库里选文件夹(也仍可手输)
    findViewById<View>(R.id.btnBackupDir).setOnClickListener {
        showDirPicker { dir -> etBackupDir.setText(dir) }
    }
    setDownloadDir.text = UiPrefs.downloadTreeName(this).ifBlank { "下载目录" }
    findViewById<View>(R.id.btnDownloadDir).setOnClickListener { showDownloadDirDialog() }
    findViewById<View>(R.id.btnSaveBackup).setOnClickListener { saveBackup(swBackup.isChecked) }
    findViewById<View>(R.id.btnBackupNow).setOnClickListener {
        swBackup.isChecked = true
        saveBackup(true)
        ensureMediaPermission()
        PhotoBackupScheduler.runNow(this)
        toast("已加入备份任务,后台执行")
    }
    if (BackupConfig.enabled(this)) PhotoBackupScheduler.schedule(this)
}

internal fun MainActivity.saveBackup(enable: Boolean) {
    val dir = etBackupDir.text?.toString()?.trim().orEmpty().ifBlank { "/lib1/手机备份" }
    BackupConfig.setTargetDir(this, dir)
    BackupConfig.setWifiOnly(this, swWifi.isChecked)
    BackupConfig.setEnabled(this, enable)
    if (enable) { ensureMediaPermission(); PhotoBackupScheduler.schedule(this); toast("已开启自动备份 → $dir") }
    else { PhotoBackupScheduler.cancel(this); toast("已关闭自动备份") }
    updateBackupStatus()
}

internal fun MainActivity.updateBackupStatus() {
    val recorded = BackupConfig.uploadedKeyCount(this)
    backupStatus.text = "上次:${BackupConfig.lastResult(this)}  ·  累计 ${BackupConfig.uploadedCount(this)} 张" +
        if (recorded > 0) "  ·  已记录 $recorded 个" else ""
    backupStatus.setOnClickListener { showBackupRecords() }
}

/** v1.8.0:展示已备份文件清单,回答「备份了哪些 / 会不会重复」。 */
internal fun MainActivity.showBackupRecords() {
    val names = BackupConfig.uploadedNames(this)
    if (names.isEmpty()) {
        toast("还没有已备份记录")
        return
    }
    val shown = names.takeLast(50).reversed()
    val sheet = Sheet(this, "已备份文件", "共 ${names.size} 个")
    sheet.text("已记录 ${names.size} 个已备份文件(按名称去重)。\n重复的同名同大小文件不会再次上传;更换备份目录会重置记录。")
    if (names.size > shown.size) sheet.text("仅显示最近 ${shown.size} 个:")
    shown.forEach { n -> sheet.text("· $n") }
    sheet.danger("清空记录") {
        sheet.dismiss()
        BackupConfig.clearUploaded(this)
        updateBackupStatus()
        toast("已清空备份记录")
    }
    sheet.tonal("关闭") { sheet.dismiss() }
    sheet.show()
}

internal fun MainActivity.ensureMediaPermission() {
    val perms = if (Build.VERSION.SDK_INT >= 33) arrayOf(
        android.Manifest.permission.READ_MEDIA_IMAGES,
        android.Manifest.permission.READ_MEDIA_VIDEO,
    ) else arrayOf(android.Manifest.permission.READ_EXTERNAL_STORAGE)
    permLauncher.launch(perms)
}

// ---------- 设置 ----------

internal fun MainActivity.setupSettings() {
    findViewById<View>(R.id.btnScan).setOnClickListener { showDiscoveryDialog() }
    findViewById<View>(R.id.btnManual).setOnClickListener { showManualDialog() }
    findViewById<View>(R.id.btnChangeToken).setOnClickListener { showTokenDialog() }
    findViewById<View>(R.id.btnSysInfo).setOnClickListener { showSysInfo() }
    findViewById<View>(R.id.btnDevices).setOnClickListener {
        startActivity(Intent(this, DevicesActivity::class.java))
    }
    findViewById<View>(R.id.btnVault).setOnClickListener {
        startActivity(Intent(this, VaultActivity::class.java))
    }
    findViewById<View>(R.id.btnCollections).setOnClickListener {
        CollectionsActivity.start(this)
    }
    findViewById<View>(R.id.btnSpace).setOnClickListener {
        SpaceActivity.start(this)
    }
    spaceBadge = findViewById(R.id.spaceBadge)
    spaceBadge?.background = GradientDrawable().apply {
        cornerRadius = dp(12).toFloat()
        setColor(ThemeColors.color(this@setupSettings, R.attr.lDanger))
    }
    setSpaceUnread(0)
    findViewById<View>(R.id.btnTrash).setOnClickListener {
        startActivity(Intent(this, TrashActivity::class.java))
    }
    findViewById<View>(R.id.btnShares).setOnClickListener {
        startActivity(Intent(this, SharesActivity::class.java))
    }
    findViewById<View>(R.id.btnAddLib).setOnClickListener { showAddLibrary() }
    findViewById<View>(R.id.btnLogin).setOnClickListener { launchLogin() }
    findViewById<View>(R.id.btnLogout).setOnClickListener { doLogout() }
    // P2:操作日志页(仅管理员可见)
    findViewById<View>(R.id.btnAudit).setOnClickListener {
        startActivity(Intent(this, AuditActivity::class.java))
    }
    // v1.7.0:活跃会话 / 用户管理 / 网络唤醒 / 维护与索引 / 存储库管理
    findViewById<View>(R.id.btnSessions).setOnClickListener {
        startActivity(Intent(this, SessionsActivity::class.java))
    }
    findViewById<View>(R.id.btnUsers).setOnClickListener {
        startActivity(Intent(this, UserAdminActivity::class.java))
    }
    findViewById<View>(R.id.btnChangePw).setOnClickListener { showChangeMyPassword() }
    findViewById<View>(R.id.btnWol).setOnClickListener {
        startActivity(Intent(this, WolActivity::class.java))
    }
    findViewById<View>(R.id.btnMaintenance).setOnClickListener {
        startActivity(Intent(this, MaintenanceActivity::class.java))
    }
    findViewById<View>(R.id.btnLibAdmin).setOnClickListener {
        startActivity(Intent(this, LibraryAdminActivity::class.java))
    }
    // v1.8.0 版本检查 / 更新
    findViewById<View>(R.id.btnVersionCheck).setOnClickListener {
        startActivity(Intent(this, VersionCheckActivity::class.java))
    }
    // v1.8.5 生物识别总开关:只切开关,不校验硬件——没指纹的设备由 authenticate 的降级路径兜底。
    val swBio = findViewById<com.google.android.material.materialswitch.MaterialSwitch>(R.id.swSettingsBio)
    swBio.isChecked = BiometricGate.isEnabled(this)
    swBio.setOnCheckedChangeListener { _, checked ->
        BiometricGate.setEnabled(this, checked)
        toast(if (checked) "已开启指纹登录与保险箱解锁" else "已关闭指纹登录与保险箱解锁")
    }
    // 分组折叠:高级管理默认收起,点击标题行展开/收起(切换容器可见性 + 文案 + 箭头)
    val advHeader = findViewById<View>(R.id.rowAdvancedHeader)
    val advGroup = findViewById<View>(R.id.advancedGroup)
    val advToggle = findViewById<TextView>(R.id.advancedToggle)
    val advArrow = findViewById<ImageView>(R.id.advancedArrow)
    advHeader.setOnClickListener {
        val expand = advGroup.visibility != View.VISIBLE
        advGroup.visibility = if (expand) View.VISIBLE else View.GONE
        advToggle.text = if (expand) "收起" else "展开"
        advArrow.rotation = if (expand) 90f else 0f
    }
}

/** 服务端 /api/audit 仅管理员可用:口令模式视为管理员;多用户模式需 sessionRole==admin。 */
internal fun MainActivity.canAdmin(): Boolean = !ServerConfig.multiUser || ServerConfig.sessionRole == "admin"

internal fun MainActivity.doLogout() {
    lifecycleScope.launch {
        try { withContext(Dispatchers.IO) { client.logout() } } catch (_: Exception) { }
        // 退出登录等于「重新开始」:对话空间通知游标一并重置,避免串号提醒。
        SpaceNotifyConfig.reset(this@doLogout)
        ServerConfig.clearSession()
        bindSettings()
        toast("已退出登录")
    }
}

internal fun MainActivity.showTokenDialog() {
    val sheet = Sheet(this, "修改访问口令", "至少 4 位;两项都留空 = 取消口令")
    sheet.input("新口令", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.input("确认口令", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.primary("保存") { doSaveToken(sheet) }
    sheet.onEnter { doSaveToken(sheet) }
    sheet.show()
}

/** 修改当前登录账号的密码(POST /api/users/password,需验证原密码)。 */
internal fun MainActivity.showChangeMyPassword() {
    val sheet = Sheet(this, "修改我的密码", "至少 4 位;需先验证原密码")
    sheet.input("原密码", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.input("新密码", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.input("确认新密码", "", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
    sheet.primary("保存") { doChangeMyPassword(sheet) }
    sheet.onEnter { doChangeMyPassword(sheet) }
    sheet.show()
}

internal fun MainActivity.doChangeMyPassword(sheet: Sheet) {
    val old = sheet.value(0)
    val nw = sheet.value(1)
    val nw2 = sheet.value(2)
    if (old.isEmpty()) { sheet.inputView(0)?.error = "请输入原密码"; return }
    if (nw.length < 4) { sheet.inputView(1)?.error = "新密码至少 4 位"; return }
    if (nw != nw2) { sheet.inputView(2)?.error = "两次输入不一致"; return }
    if (nw == old) { sheet.inputView(1)?.error = "新密码不能与原密码相同"; return }
    lifecycleScope.launch {
        try {
            withContext(Dispatchers.IO) { client.changeMyPassword(old, nw) }
            sheet.dismiss()
            toast("密码已更新,下次登录使用新密码")
        } catch (e: Exception) { toast("失败: ${e.message}") }
    }
}

internal fun MainActivity.doSaveToken(sheet: Sheet) {
    val a = sheet.value(0)
    val b = sheet.value(1)
    // 允许「两项都留空」清空口令(保留旧的“留空=不设口令”能力);否则长度≥4 且两次一致
    if (a.isNotEmpty() || b.isNotEmpty()) {
        if (a.length < 4) { sheet.inputView(0)?.error = "口令至少 4 位"; return }
        if (a != b) { sheet.inputView(1)?.error = "两次输入不一致"; return }
    }
    lifecycleScope.launch {
        try {
            withContext(Dispatchers.IO) { client.updateToken(a) }
            ServerConfig.token = a
            sheet.dismiss()
            bindSettings()
            toast(if (a.isEmpty()) "已取消口令" else "口令已更新")
        } catch (e: Exception) { toast("失败: ${e.message}") }
    }
}

internal fun MainActivity.showSysInfo() {
    val activity = this
    lifecycleScope.launch {
        try {
            val o = withContext(Dispatchers.IO) { client.settingsInfo() }
            val idx = o.optJSONObject("index")
            val sheet = Sheet(activity, "系统信息", "服务端运行状态")
            sheet.section("应用")
            sheet.keyValue("版本", o.optString("version"))
            sheet.keyValue("口令", if (o.optBoolean("tokenSet")) "已设置" else "未设置")
            sheet.keyValue("保险箱", if (o.optBoolean("vaultExists")) "已创建" else "未创建")
            sheet.section("设备")
            sheet.keyValue("多用户", if (o.optBoolean("multiUser")) "已开启(${o.optInt("userCount")} 个用户)" else "未开启")
            sheet.keyValue("空闲锁屏", "${o.optInt("idleLockMinutes")} 分钟")
            sheet.section("网络")
            sheet.keyValue("端口", o.optInt("port").toString())
            sheet.keyValue("ffmpeg", if (o.optBoolean("ffmpeg")) "可用" else "未安装")
            sheet.section("存储")
            sheet.keyValue("存储库", "${o.optInt("libCount")} 个")
            sheet.keyValue("回收站保留", "${o.optInt("trashRetentionDays")} 天")
            sheet.keyValue("转码缓存上限", "${o.optInt("transcodeCacheMB")} MB")
            if (idx != null) {
                sheet.keyValue("索引扫描中", if (idx.optBoolean("scanning")) "是" else "否")
                val stats = idx.optJSONObject("stats")
                if (stats != null) {
                    sheet.keyValue(
                        "媒体统计",
                        "视频 ${stats.optInt("video")} · 图片 ${stats.optInt("image")} · 音乐 ${stats.optInt("audio")}",
                    )
                }
            }
            sheet.tonal("关闭") { sheet.dismiss() }
            sheet.show()
        } catch (e: Exception) { toast("读取失败: ${e.message}") }
    }
}

/** 最近活跃时间(秒 → MM-dd HH:mm)。 */
internal fun MainActivity.fmtLastSeen(sec: Long): String =
    if (sec <= 0) "-" else java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.getDefault())
        .format(java.util.Date(sec * 1000))

/** 本机局域网 IPv4(用于在设备列表里标「本机」);取不到返回 null。 */
internal fun MainActivity.localIpv4(): String? = try {
    java.net.NetworkInterface.getNetworkInterfaces().toList()
        .flatMap { it.inetAddresses.toList() }
        .firstOrNull { it is java.net.Inet4Address && !it.isLoopbackAddress }
        ?.hostAddress
} catch (_: Exception) { null }

/**
 * 按设备名/UA 猜平台:Android 系关键词与桌面系统关键词都不含时视为未知。
 * 返回(图标, 平台中文名),只用于展示,不影响任何功能逻辑。
 * 说明:okhttp 仍归 Android —— 本 App 自己请求的 UA 就是 "okhttp/x"(截图里 192.168.10.3
 * 那台正是本机),移到脚本类会把本机错标成「命令行/脚本」。python/curl/wget/go-http 这类
 * 无 android/mobile 的脚本客户端单独归到「命令行/脚本」,避免显示成手机或彻底未知。
 */
internal fun MainActivity.devicePlatform(ua: String): Pair<Int, String> {
    val s = ua.trim().lowercase()
    if (s.isEmpty()) return Pair(R.drawable.ic_device_unknown, "未知设备")
    val androidKw = listOf("android", "mobile", "okhttp", "dalvik")
    // "pc" 是 "crop"/"pci" 的子串会误判,去掉;windows/macintosh/linux/x11/desktop 已足够识别桌面。
    val desktopKw = listOf("windows", "macintosh", "linux", "x11", "desktop")
    val scriptKw = listOf("python", "curl", "wget", "go-http", "libwww", "java/")
    return when {
        androidKw.any { it in s } -> Pair(R.drawable.ic_device_phone, "Android 手机")
        scriptKw.any { it in s } -> Pair(R.drawable.ic_device_desktop, "命令行/脚本")
        desktopKw.any { it in s } -> Pair(R.drawable.ic_device_desktop, "桌面电脑")
        else -> Pair(R.drawable.ic_device_unknown, "未知设备")
    }
}

internal fun MainActivity.showDevices() {
    val activity = this
    lifecycleScope.launch {
        try {
            val list = withContext(Dispatchers.IO) { client.devices() }
            val myIp = withContext(Dispatchers.IO) { localIpv4() }
            val online = list.count { it.online }
            val blocked = list.count { it.blocked }
            val sheet = Sheet(activity, "已连接设备", "共 ${list.size} 台 · 在线 $online 台 · 已禁止 $blocked 台")
            if (list.isEmpty()) sheet.text("暂无设备记录")
            for (d in list) {
                val isMe = !myIp.isNullOrBlank() && d.ip == myIp
                val label = d.alias.ifBlank { d.name }.ifBlank { d.ip } + if (isMe) "(本机)" else ""
                // 在线设备显示绿点「● 在线」,禁止的显示「已禁止」,否则显示最近活跃。
                val status = when {
                    d.blocked -> "已禁止"
                    d.online -> "● 在线"
                    else -> "最近活跃 " + fmtLastSeen(d.last)
                }
                val (icon, platform) = devicePlatform(d.ua)
                val subtitle = buildString {
                    append(platform)
                    if (d.ip.isNotBlank()) append(" · ").append(d.ip)
                    if (d.ua.isNotBlank()) append(" · ").append(d.ua.take(40))
                }
                // 管理员点设备行进入详情:可改别名/禁止/踢下线;普通用户仅查看。
                sheet.row(icon, label, subtitle = subtitle, value = status,
                    destructive = d.blocked) {
                    showDeviceDetail(d)
                }
            }
            if (list.isNotEmpty()) sheet.danger("清空记录") { confirmClearDevices(sheet) }
            sheet.tonal("关闭") { sheet.dismiss() }
            sheet.show()
        } catch (e: Exception) { toast("读取失败: ${e.message}") }
    }
}

/** 单台设备详情:管理员可改别名、禁止访问、踢下线。 */
private fun MainActivity.showDeviceDetail(d: com.linnas.app.Device) {
    val detail = Sheet(this, d.alias.ifBlank { d.name }.ifBlank { d.ip })
    detail.keyValue("IP", d.ip.ifBlank { "-" })
    detail.keyValue("客户端", d.ua.ifBlank { "未知" })
    detail.keyValue("首次访问", fmtLastSeen(d.first))
    detail.keyValue("最近活跃", fmtLastSeen(d.last))
    detail.keyValue("访问次数", d.count.toString())
    if (d.blocked) detail.keyValue("状态", "已禁止访问")
    if (canAdmin()) {
        detail.input("设备别名(留空清除)", d.alias)
        detail.primary("保存别名") {
            val alias = detail.value()
            val blocked = d.blocked
            detail.dismiss()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.updateDevice(d.id, alias, blocked) }
                    toast("别名已保存"); showDevices()
                } catch (e: Exception) { toast("失败: ${e.message}") }
            }
        }
        detail.tonal(if (d.blocked) "解除禁止" else "禁止访问") {
            detail.dismiss()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.updateDevice(d.id, d.alias, !d.blocked) }
                    toast(if (d.blocked) "已解除禁止" else "已禁止访问"); showDevices()
                } catch (e: Exception) { toast("失败: ${e.message}") }
            }
        }
        if (d.id.isNotBlank()) {
            detail.danger("踢下线") {
                detail.dismiss()
                confirmKickDevice(d)
            }
        }
    }
    detail.tonal("关闭") { detail.dismiss() }
    detail.show()
}

private fun MainActivity.confirmKickDevice(d: com.linnas.app.Device) {
    val confirm = Sheet(this, "踢下线?", "将吊销该 IP 的全部登录会话,设备需重新登录")
    confirm.danger("确认踢下线") {
        confirm.dismiss()
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.kickDevice(d.id) }
                toast("已踢下线")
            } catch (e: Exception) { toast("失败: ${e.message}") }
        }
    }
    confirm.tonal("取消") { confirm.dismiss() }
    confirm.show()
}

internal fun MainActivity.confirmClearDevices(sheet: Sheet) {
    val confirm = Sheet(this, "清空设备记录?", "仅清除访问记录,不影响正在使用的设备")
    confirm.danger("清空") {
        confirm.dismiss()
        sheet.dismiss()
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.clearDevices() }
                toast("已清空")
            } catch (e: Exception) { toast("失败: ${e.message}") }
        }
    }
    confirm.tonal("取消") { confirm.dismiss() }
    confirm.show()
}

internal fun MainActivity.bindSettings() {
    // 优先展示服务端自定义名(替代裸 IP);没连上时显示地址或「未连接」。
    val srvName = Prefs.serverNameFor(ServerConfig.baseUrl).trim()
    val srvHost = ServerConfig.host().trim()
    setServer.text = srvName.ifBlank { srvHost }.ifBlank { "未连接" }
    setServerAddr.text = if (srvName.isBlank()) "" else srvHost
    setServerAddr.visibility = if (setServerAddr.text.isBlank()) android.view.View.GONE else android.view.View.VISIBLE
    setToken.text = if (ServerConfig.token.isBlank()) "无口令" else "口令已设置"
    setServerVersion.text = if (serverVersion.isBlank()) "" else "服务端 v$serverVersion"
    val appVer = try {
        packageManager.getPackageInfo(packageName, 0).versionName
    } catch (_: Exception) { null }
    setAppVersion.text = "linNas App v" + (appVer ?: "")
    val loggedIn = ServerConfig.sessionUser.isNotBlank()
    val lb = findViewById<View>(R.id.btnLogin)
    val lo = findViewById<View>(R.id.btnLogout)
    lb.visibility = if (loggedIn) View.GONE else View.VISIBLE
    lo.visibility = if (loggedIn) View.VISIBLE else View.GONE
    val who = findViewById<TextView>(R.id.setLoginUser)
    who.text = if (loggedIn) "已登录:${ServerConfig.sessionUser}(${roleLabel(ServerConfig.sessionRole)})" else "未登录(口令访问)"
    // P2:操作日志仅管理员可见
    findViewById<View>(R.id.btnAudit).visibility = if (canAdmin()) View.VISIBLE else View.GONE
    // v1.7.0:用户管理 / 维护与索引 / 存储库管理 仅管理员可见;会话与网络唤醒所有人可用
    val adminVisible = if (canAdmin()) View.VISIBLE else View.GONE
    findViewById<View>(R.id.btnUsers).visibility = adminVisible
    findViewById<View>(R.id.btnMaintenance).visibility = adminVisible
    findViewById<View>(R.id.btnLibAdmin).visibility = adminVisible
    // 修改我的密码:多用户会话改自己的密码(口令模式无账号,隐藏)
    findViewById<View>(R.id.btnChangePw).visibility = if (loggedIn) View.VISIBLE else View.GONE
    // 高级分组:权限导致高级项全部不可见时,整组标题一并隐藏;否则保持可用
    // (btnUsers 已提升到账号区,不再参与本组可见性判定)
    val advIds = intArrayOf(
        R.id.btnAudit, R.id.btnSessions, R.id.btnWol,
        R.id.btnMaintenance, R.id.btnLibAdmin, R.id.btnAddLib
    )
    val anyAdvanced = advIds.any { findViewById<View>(it).visibility == View.VISIBLE }
    findViewById<View>(R.id.rowAdvancedHeader).visibility =
        if (anyAdvanced) View.VISIBLE else View.GONE
    bindUploadLimit()
}

/**
 * 上传限速设置:默认关闭=不限速;开启后按 KB/s 限速,正在进行的任务立即生效。
 * 速率由 UploadService 读取 Prefs(PREF_LIMIT_ON / PREF_LIMIT_KBPS),这里只负责 UI。
 */
internal fun MainActivity.bindUploadLimit() {
    val swLimit = findViewById<MaterialSwitch>(R.id.swUploadLimit) ?: return
    val limitWrap = findViewById<View>(R.id.uploadLimitWrap)
    val etLimit = findViewById<TextInputEditText>(R.id.etUploadLimit)
    val limitHint = findViewById<TextView>(R.id.uploadLimitHint)
    fun renderLimitUi() {
        val on = swLimit.isChecked
        limitWrap.visibility = if (on) View.VISIBLE else View.GONE
        limitHint.text = if (on) "已开启:多文件同时上传时共享该速率,立即生效" else "关闭时不限速"
    }
    swLimit.isChecked = Prefs.getBool(UploadService.PREF_LIMIT_ON, false)
    val savedKbps = Prefs.get(UploadService.PREF_LIMIT_KBPS, "1024").toLongOrNull() ?: 1024
    etLimit.setText(if (savedKbps > 0) savedKbps.toString() else "1024")
    renderLimitUi()
    // 用 OnCheckedChangeListener 会在下面 renderLimitUi 里 setChecked 时反复触发,
    // 这里只在用户点击时响应,避免初始化阶段写 Prefs。
    swLimit.setOnClickListener {
        val checked = swLimit.isChecked
        Prefs.setBool(UploadService.PREF_LIMIT_ON, checked)
        if (checked && (etLimit.text?.toString()?.toLongOrNull() ?: 0L) <= 0) {
            etLimit.setText("1024")
        }
        renderLimitUi()
    }
    findViewById<View>(R.id.btnSaveUploadLimit).setOnClickListener {
        val kbps = etLimit.text?.toString()?.trim()?.toLongOrNull() ?: 0
        if (kbps !in 1..1_048_576) {
            toast("请输入 1–1048576 之间的 KB/s")
            return@setOnClickListener
        }
        Prefs.set(UploadService.PREF_LIMIT_KBPS, kbps.toString())
        Prefs.setBool(UploadService.PREF_LIMIT_ON, true)
        swLimit.isChecked = true
        renderLimitUi()
        toast("已保存:$kbps KB/s(正在上传的任务立即生效)")
    }
}
