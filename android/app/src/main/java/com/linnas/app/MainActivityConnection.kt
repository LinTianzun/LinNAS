package com.linnas.app

import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.text.InputType
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.journeyapps.barcodescanner.ScanOptions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// ---------- 连接 ----------

internal fun MainActivity.setConnState(state: String) {
    val (color, label) = when (state) {
        "online" -> R.color.mint to "已连接"
        "connecting" -> R.color.amber to "连接中"
        else -> R.color.danger to "未连接"
    }
    connDot.backgroundTintList = ContextCompat.getColorStateList(this, color)
    connText.text = label
}

internal fun MainActivity.connectAndLoad(silent: Boolean = false) {
    if (ServerConfig.baseUrl.isBlank()) { showDiscoveryDialog(); return }
    setConnState("connecting")
    lifecycleScope.launch {
        val ok = withContext(Dispatchers.IO) { client.health() }
        if (!ok) {
            setConnState("offline")
            if (libs.isEmpty()) showDiscoveryDialog() else if (!silent) showDiscoveryDialog()
            return@launch
        }
        // M7 多用户:探测 /api/auth/status,未登录则跳登录页
        val auth = try { withContext(Dispatchers.IO) { client.authStatus() } } catch (_: Exception) { null }
        val multiUser = auth?.optBoolean("multiUser") == true
        ServerConfig.multiUser = multiUser
        if (multiUser && ServerConfig.sessionToken.isBlank()) {
            launchLogin()
            return@launch
        }
        loadAfterAuth(silent)
    }
}

internal fun MainActivity.launchLogin() {
    loginLauncher.launch(Intent(this, LoginActivity::class.java))
}

internal fun MainActivity.loadAfterAuth(silent: Boolean = true) {
    lifecycleScope.launch {
        val loadedLibs = try { withContext(Dispatchers.IO) { client.libs() } }
        catch (e: Exception) {
            if (ServerConfig.multiUser) {
                setConnState("offline")
                toast(e.message ?: "未登录或登录已过期")
                launchLogin()
            } else {
                setConnState("offline")
                toast("加载失败: ${e.message}")
            }
            return@launch
        }
        val loadedDisks = withContext(Dispatchers.IO) { client.disks() }
        serverVersion = withContext(Dispatchers.IO) { client.version() }
        // 服务端自定义显示名(如「客厅NAS」):缓存后用于替代 IP 展示。
        val remoteName = withContext(Dispatchers.IO) { client.serverName() }
        if (remoteName.isNotBlank()) Prefs.setServerName(ServerConfig.baseUrl, remoteName)
        withContext(Dispatchers.Main) {
            libs = loadedLibs
            disksList = loadedDisks
            setConnState("online")
            bindSettings()
            if (curPath.isEmpty()) showRoot() else loadDir()
            updateDiskInfo()
        }
    }
}

// ---------- 存储库根 / 进入存储库 ----------

internal fun MainActivity.showRoot() {
    curPath = ""
    crumbs.clear()
    allRows = libs.map { ListRow.Lib(it) }
    renderCrumbs()
    applyAndSubmit(allRows)
}

internal fun MainActivity.enterLib(lib: Library) {
    curPath = "/${lib.id}"
    crumbs.clear()
    crumbs.add("存储库" to "")
    crumbs.add(lib.name to curPath)
    loadDir()
}

// ---------- 扫码配对 ----------

internal fun MainActivity.startQrScan() {
    val opts = ScanOptions().apply {
        setDesiredBarcodeFormats(ScanOptions.QR_CODE)
        setPrompt("对准电脑 linNas 配对页上的二维码")
        setBeepEnabled(false)
        // 扫码页锁定竖屏(与 manifest 覆盖 zxing 的 sensorLandscape 呼应)
        setOrientationLocked(true)
    }
    try {
        scanLauncher.launch(opts)
    } catch (e: Exception) {
        toast("无法打开相机:${e.message}")
    }
}

/** 读取用户用系统文件夹选择器选中的目录名。 */
internal fun MainActivity.queryTreeName(uri: Uri): String = try {
    contentResolver.query(uri, null, null, null, null)?.use { c ->
        val idx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        if (idx >= 0 && c.moveToFirst()) c.getString(idx) else null
    } ?: uri.lastPathSegment ?: "已选文件夹"
} catch (_: Exception) {
    uri.lastPathSegment ?: "已选文件夹"
}

// ---------- 发现 / 手动连接 ----------

internal fun MainActivity.showDiscoveryDialog() {
    val sheet = Sheet(this, "发现服务器", "自动搜索同一 WiFi 下的电脑")
    val status = ScreenUi.note(this, "正在自动搜索(广播 + mDNS + 网段扫描)…")
    val list = sheet.customArea()
    list.addView(status)
    sheet.tonal("手动输入") { sheet.dismiss(); showManualDialog() }
    sheet.tonal("扫码配对") { sheet.dismiss(); startQrScan() }
    sheet.show()

    val shown = HashSet<String>()
    lifecycleScope.launch {
        val servers = Discovery.discover { s ->
            runOnUiThread {
                if (!shown.add("${s.ip}:${s.port}")) return@runOnUiThread
                status.text = "找到 ${shown.size} 台服务器,点一下连接"
                val row = layoutInflater.inflate(R.layout.item_server, list, false)
                row.findViewById<TextView>(R.id.srvName).text = s.name + " · " + s.ip
                row.findViewById<TextView>(R.id.srvMeta).text =
                    (if (s.version.isNotBlank()) "v${s.version}  ·  " else "") + "点击连接"
                row.setOnClickListener {
                    if (s.name.isNotBlank()) Prefs.setServerName(s.baseUrl, s.name)
                    ServerConfig.baseUrl = s.baseUrl
                    sheet.dismiss()
                    connectAndLoad()
                }
                list.addView(row)
            }
        }
        if (servers.isEmpty()) {
            runOnUiThread {
                status.text = "没找到服务器。确认电脑端已启动、手机连的是同一个 WiFi;也可点「扫码配对」扫电脑上的二维码。"
            }
        }
    }
}

internal fun MainActivity.showManualDialog() {
    val sheet = Sheet(this, "手动连接", "输入电脑上 linNas 服务的地址")
    sheet.input("http://192.168.x.x:52700", ServerConfig.baseUrl.ifBlank { "http://" })
    sheet.input(
        "口令(没有可留空)", ServerConfig.token,
        InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD,
    )
    sheet.primary("连接") {
        val addr = sheet.value(0)
        if (!addr.startsWith("http://") && !addr.startsWith("https://")) {
            sheet.inputView(0)?.error = "地址需以 http:// 或 https:// 开头"
            return@primary
        }
        ServerConfig.baseUrl = addr
        ServerConfig.token = sheet.value(1)
        sheet.dismiss()
        connectAndLoad()
    }
    sheet.tonal("取消") { sheet.dismiss() }
    sheet.show()
}
