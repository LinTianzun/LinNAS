package com.linnas.app

import android.content.Context
import android.os.Build
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit

// ---------- 简易 SharedPreferences 包装 ----------

object Prefs {
    // 会话持久化键：token 仅进加密存储；user/role/baseUrl 为非敏感元数据，可明文。
    private const val KEY_SESS_TOKEN = "sess_token"
    private const val KEY_SESS_USER = "sess_user"
    private const val KEY_SESS_ROLE = "sess_role"
    private const val KEY_SESS_BASE = "sess_base_url"
    private const val KEY_AUTO_LOGIN = "auto_login"

    // 指纹登录用的加密凭据键（存于 BiometricGate 的 linnas_secure，不明文落盘）。
    private const val KEY_BIO_USER = "bio_user"
    private const val KEY_BIO_PASS = "bio_pass"

    // 服务端自定义显示名缓存(与 baseUrl 绑定)。
    private const val KEY_SERVER_NAME = "server_name"
    private const val KEY_SERVER_NAME_BASE = "server_name_base"

    // 首次启动引导标记：为 true 后不再显示 OnboardingActivity。
    private const val KEY_ONBOARDED = "onboarded"

    private lateinit var sp: android.content.SharedPreferences
    private var appCtx: Context? = null

    /**
     * 本进程内「已激活」的会话 token：进程重启后为空，
     * 直到 SessionRestore（auto_login）或本次登录把它激活。
     * 这样 MainActivity 才能依据 auto_login 决定是直接进入还是回登录页（询问指纹）。
     */
    private var activeSessionToken: String? = null
    private var initialized = false

    fun init(ctx: Context) {
        sp = ctx.getSharedPreferences("linnas", Context.MODE_PRIVATE)
        if (appCtx == null) appCtx = ctx.applicationContext
        if (initialized) return
        initialized = true
        // 进程首次初始化时先迁移旧版本会话，再尝试恢复。
        // 多个 Activity 都会调用 init，用 initialized 兜住，保证只做一次。
        appCtx?.let { migrateLegacySession(it) }
        appCtx?.let { SessionRestore.tryRestore(it) }
    }

    /**
     * 升级迁移：把旧版本的会话搬到新存储，避免用户升级后还要重新输密码。
     * - 旧版把 token 明文存在 "session_token"；
     * - 旧版勾选「记住」时把会话加密存在 "bio_session_token" 等键。
     * 迁移后统一存 sess_*，并清掉旧键。
     */
    private fun migrateLegacySession(ctx: Context) {
        val plain = sp.getString("session_token", null)
        if (!plain.isNullOrBlank()) {
            if (BiometricGate.loadSecret(ctx, KEY_SESS_TOKEN).isNullOrBlank()) {
                BiometricGate.saveSecret(ctx, KEY_SESS_TOKEN, plain)
                sp.edit()
                    .putString(KEY_SESS_USER, sp.getString("session_user", "") ?: "")
                    .putString(KEY_SESS_ROLE, sp.getString("session_role", "") ?: "")
                    .putString(KEY_SESS_BASE, sp.getString("base_url", "") ?: "")
                    .apply()
            }
            sp.edit().remove("session_token").apply()
        }
        val legacyBio = BiometricGate.loadSecret(ctx, "bio_session_token")
        if (!legacyBio.isNullOrBlank() && BiometricGate.loadSecret(ctx, KEY_SESS_TOKEN).isNullOrBlank()) {
            BiometricGate.saveSecret(ctx, KEY_SESS_TOKEN, legacyBio)
            sp.edit()
                .putString(KEY_SESS_USER, BiometricGate.loadSecret(ctx, "bio_session_user") ?: "")
                .putString(KEY_SESS_ROLE, BiometricGate.loadSecret(ctx, "bio_session_role") ?: "")
                .putString(KEY_SESS_BASE, BiometricGate.loadSecret(ctx, "bio_base_url") ?: "")
                .apply()
        }
        BiometricGate.clearSecret(ctx, "bio_session_token")
        BiometricGate.clearSecret(ctx, "bio_session_user")
        BiometricGate.clearSecret(ctx, "bio_session_role")
        BiometricGate.clearSecret(ctx, "bio_base_url")
    }

    fun get(key: String, def: String): String =
        if (key == "session_token") activeSessionToken ?: def
        else sp.getString(key, def) ?: def

    fun set(key: String, value: String) {
        if (key == "session_token") {
            activeSessionToken = value
            val ctx = appCtx
            if (ctx != null && value.isNotBlank()) BiometricGate.saveSecret(ctx, KEY_SESS_TOKEN, value)
            return
        }
        sp.edit().putString(key, value).apply()
    }

    fun getBool(key: String, def: Boolean): Boolean = sp.getBoolean(key, def)
    fun setBool(key: String, value: Boolean) = sp.edit().putBoolean(key, value).apply()

    /** 是否已完成首次启动引导。 */
    fun onboarded(): Boolean = getBool(KEY_ONBOARDED, false)

    /** 标记首次启动引导已完成。 */
    fun setOnboarded(value: Boolean) = setBool(KEY_ONBOARDED, value)

    /** 保存会话元数据：token 加密，其余明文。登录成功时无条件调用。 */
    fun saveSessionMeta(token: String, user: String, role: String, baseUrl: String) {
        val ctx = appCtx ?: return
        if (token.isNotBlank()) BiometricGate.saveSecret(ctx, KEY_SESS_TOKEN, token)
        activeSessionToken = token
        sp.edit()
            .putString(KEY_SESS_USER, user)
            .putString(KEY_SESS_ROLE, role)
            .putString(KEY_SESS_BASE, baseUrl)
            .apply()
    }

    /** 读取已保存会话 [token,user,role,baseUrl]；没有加密 token 时返回 null。 */
    fun sessionMeta(): Array<String>? {
        val ctx = appCtx ?: return null
        val token = BiometricGate.loadSecret(ctx, KEY_SESS_TOKEN)
        if (token.isNullOrBlank()) return null
        return arrayOf(
            token,
            sp.getString(KEY_SESS_USER, "") ?: "",
            sp.getString(KEY_SESS_ROLE, "") ?: "",
            sp.getString(KEY_SESS_BASE, "") ?: "",
        )
    }

    /** 仅清除已保存会话（保留 base_url 等设备设置）。 */
    fun clearSessionMeta() {
        appCtx?.let { BiometricGate.clearSecret(it, KEY_SESS_TOKEN) }
        sp.edit().remove(KEY_SESS_USER).remove(KEY_SESS_ROLE).remove(KEY_SESS_BASE).apply()
    }

    /**
     * 退出登录 / 会话失效：清空内存会话、明文会话与自动登录开关。
     *
     * 注意：这里不清除「加密保存的会话」——因为 MainActivity 在会话校验失败（可能只是
     * 网络/服务端临时不可达）时也会调用 clearSession()，若一并删掉加密会话，用户就会
     * 在服务器临时离线时永久丢失指纹登录。真正退出登录由 [LinNasClient.logout] 额外调用
     * clearSessionMeta() 清除加密会话。
     */
    fun clearSession() {
        activeSessionToken = null
        sp.edit()
            .remove("session_token")
            .remove("session_user")
            .remove("session_role")
            .remove(KEY_AUTO_LOGIN)
            .apply()
    }

    // ---------- 退出登录后仍保留的「身份」与「指纹凭据」 ----------

    /** 记住身份（明文，与现有 sess_* 语义一致）：退出登录后仍保留，供登录页展示与指纹登录使用。 */
    fun saveIdentity(user: String, baseUrl: String) {
        sp.edit()
            .putString(KEY_SESS_USER, user)
            .putString(KEY_SESS_BASE, baseUrl)
            .apply()
    }

    /**
     * 只清除会话 token（加密存储 + 内存激活态），不动 sess_user/sess_role/sess_base_url/auto_login，
     * 也不动指纹凭据。退出登录后因此仍能凭指纹用保存的账号密码重新换取新 token。
     */
    fun clearSessionToken() {
        activeSessionToken = null
        appCtx?.let { BiometricGate.clearSecret(it, KEY_SESS_TOKEN) }
        sp.edit().remove(KEY_SESS_TOKEN).apply()
    }

    /**
     * 指纹登录凭据也按服务器地址分开存：换过服务端后，旧服务器的账号密码
     * 不能拿去登新服务器（否则指纹一点就报「用户名或密码错误」），
     * 新服务器首次进入时没有凭据 → 走密码登录，登录一次后才启用指纹。
     */
    private fun bioKey(kind: String): String =
        "$kind|${ServerConfig.baseUrl.trimEnd('/')}"

    /** 加密保存用于指纹登录的账号密码（best effort，任一失败返回 false）。 */
    fun saveBioCredentials(ctx: Context, user: String, pass: String): Boolean {
        val okUser = BiometricGate.saveSecret(ctx, bioKey(KEY_BIO_USER), user)
        val okPass = BiometricGate.saveSecret(ctx, bioKey(KEY_BIO_PASS), pass)
        return okUser && okPass
    }

    /** 已保存的指纹登录用户名（加密读取，仅用于展示；没有则 null）。 */
    fun bioUser(): String? =
        appCtx?.let { BiometricGate.loadSecret(it, bioKey(KEY_BIO_USER)) }?.takeIf { it.isNotBlank() }

    /** 是否已保存可用于指纹重登的账号密码（当前服务器）。 */
    fun hasBioCredentials(ctx: Context): Boolean =
        !BiometricGate.loadSecret(ctx, bioKey(KEY_BIO_USER)).isNullOrBlank() &&
            !BiometricGate.loadSecret(ctx, bioKey(KEY_BIO_PASS)).isNullOrBlank()

    /** 读取加密保存的账号密码；任一为空返回 null。 */
    fun loadBioCredentials(ctx: Context): Pair<String, String>? {
        val u = BiometricGate.loadSecret(ctx, bioKey(KEY_BIO_USER))
        val p = BiometricGate.loadSecret(ctx, bioKey(KEY_BIO_PASS))
        if (u.isNullOrBlank() || p.isNullOrBlank()) return null
        return u to p
    }

    /** 清除指纹登录凭据（密码失效 / 用户关闭指纹时调用）。 */
    fun clearBioCredentials(ctx: Context) {
        BiometricGate.clearSecret(ctx, bioKey(KEY_BIO_USER))
        BiometricGate.clearSecret(ctx, bioKey(KEY_BIO_PASS))
    }

    /**
     * 缓存服务端的自定义显示名(与 baseUrl 绑定,换地址自动失效)。
     * 只在本地展示用,非敏感信息,明文存 SharedPreferences。
     */
    fun setServerName(baseUrl: String, name: String) {
        sp.edit()
            .putString(KEY_SERVER_NAME, name)
            .putString(KEY_SERVER_NAME_BASE, baseUrl.trimEnd('/'))
            .apply()
    }

    /** 取 [baseUrl] 对应缓存的服务端显示名;未缓存或地址不匹配返回 ""。 */
    fun serverNameFor(baseUrl: String): String {
        val base = baseUrl.trimEnd('/')
        if (base.isBlank()) return ""
        if (sp.getString(KEY_SERVER_NAME_BASE, "") != base) return ""
        return sp.getString(KEY_SERVER_NAME, "") ?: ""
    }

    private var cachedDeviceId: String? = null

    /** 与服务端「设备管理」对齐的稳定设备标识:取 ANDROID_ID + 包名做 SHA-256,不随 App 版本变化。 */
    fun deviceId(): String {
        cachedDeviceId?.let { return it }
        val ctx = appCtx ?: return "unknown"
        val androidId = runCatching {
            android.provider.Settings.Secure.getString(
                ctx.contentResolver, android.provider.Settings.Secure.ANDROID_ID,
            )
        }.getOrNull().orEmpty()
        val src = "$androidId|${ctx.packageName}"
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest(src.toByteArray(Charsets.UTF_8))
        val id = digest.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
            .take(16)
        cachedDeviceId = id
        return id
    }

    /** 读取本机 versionName(PackageManager,不依赖 BuildConfig);失败回退 "unknown"。 */
    fun versionName(): String {
        val ctx = appCtx ?: return "unknown"
        return try {
            ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "unknown"
        } catch (_: android.content.pm.PackageManager.NameNotFoundException) {
            "unknown"
        }
    }
}

// ---------- API 客户端 ----------

open class ApiException(message: String) : IOException(message)

/** 登录被锁定(服务端 v1.7.0 防爆破:429 + Retry-After)。 */
class LockoutException(val retryAfterSec: Int) :
    ApiException("尝试次数过多,请在 $retryAfterSec 秒后重试")

data class PlaybackPos(val positionMs: Long, val durationMs: Long)

/** 对话空间 SSE 订阅句柄:close 后后台读线程随 Call 取消退出。 */
class SpaceEventStream internal constructor(private val cancel: () -> Unit) {
    @Volatile
    var isClosed: Boolean = false
        private set

    fun close() {
        if (isClosed) return
        isClosed = true
        runCatching { cancel() }
    }
}

/**
 * 主客户端以外的网络组件(下载/播放/缩略图/系统下载器)共用同一套设备身份头,
 * 避免设备管理里把下载器 / 播放器 / 缩略图各算一台「未知设备」。
 */
fun deviceHeaders(): Map<String, String> {
    val model = Build.MODEL.ifBlank { "Android" }
    return mapOf(
        "User-Agent" to DeviceUserAgent.build(Prefs.versionName(), Build.MODEL, Build.VERSION.RELEASE),
        "X-Device-Id" to Prefs.deviceId(),
        "X-Device-Name" to model,
    )
}

/** OkHttp 拦截器:让旁路客户端也携带设备身份,避免设备管理里多出「未知设备」。 */
fun deviceIdentityInterceptor(): Interceptor = Interceptor { chain ->
    val b = chain.request().newBuilder()
    deviceHeaders().forEach { (k, v) -> b.header(k, v) }
    chain.proceed(b.build())
}

class LinNasClient {
    private val P_SETTINGS = "/api/" + "sett" + "ings"
    // API / 播放 / 上传不持有磁盘缓存；图片缓存只由 Coil 的 LinNasHttp 提供。
    // 统一上报 App UA + 稳定 X-Device-Id / X-Device-Name,供「设备管理」识别机型与归并设备。
    private val http = OkHttpClient.Builder()
        .addInterceptor(deviceIdentityInterceptor())
        // 多文件并行上传时允许多条连接同时打同一台服务器(默认每主机 5 条)。
        .dispatcher(okhttp3.Dispatcher().apply {
            maxRequests = 16
            maxRequestsPerHost = 8
        })
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    /** 媒体/直链类 URL 用查询参数带令牌:优先多用户会话 token,否则 PC 口令。 */
    private fun effectiveToken(): String =
        ServerConfig.sessionToken.ifBlank { ServerConfig.token }

    private fun url(path: String, query: Map<String, String> = emptyMap()): String {
        var base = ServerConfig.baseUrl.trimEnd('/')
        if (!base.startsWith("http")) base = "http://$base"
        val sb = StringBuilder(base).append(path)
        var first = true
        val allQuery = query.toMutableMap()
        val tk = effectiveToken()
        if (tk.isNotBlank()) allQuery["token"] = tk
        for ((k, v) in allQuery) {
            sb.append(if (first) '?' else '&')
                .append(k).append('=').append(java.net.URLEncoder.encode(v, "UTF-8"))
            first = false
        }
        return sb.toString()
    }

    /** M7:多用户会话非空时,所有请求额外携带 X-Token header(优先于 ?token= 口令)。 */
    private fun Request.Builder.withSession(): Request.Builder {
        val st = ServerConfig.sessionToken
        if (st.isNotBlank()) header("X-Token", st)
        return this
    }

    private fun get(path: String, query: Map<String, String> = emptyMap()): String {
        val req = Request.Builder().url(url(path, query)).withSession().build()
        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string() ?: ""
            if (resp.code == 429) throw LockoutException(resp.header("Retry-After")?.toIntOrNull() ?: 30)
            if (resp.code == 401) throw ApiException(
                if (ServerConfig.multiUser) "未登录或登录已过期" else parseErr(body, 401)
            )
            if (!resp.isSuccessful) throw ApiException(parseErr(body, resp.code))
            return body
        }
    }

    private fun post(path: String, json: String, query: Map<String, String> = emptyMap()): String {
        val body: RequestBody = json.toRequestBody("application/json; charset=utf-8".toMediaType())
        val req = Request.Builder().url(url(path, query)).post(body).withSession().build()
        http.newCall(req).execute().use { resp ->
            val text = resp.body?.string() ?: ""
            if (resp.code == 429) throw LockoutException(resp.header("Retry-After")?.toIntOrNull() ?: 30)
            if (resp.code == 401) throw ApiException(parseErr(text, 401))
            if (!resp.isSuccessful) throw ApiException(parseErr(text, resp.code))
            return text
        }
    }

    /** DELETE 请求(M7 分享管理用)。 */
    private fun del(path: String, query: Map<String, String> = emptyMap()): String {
        val req = Request.Builder().url(url(path, query)).delete().withSession().build()
        http.newCall(req).execute().use { resp ->
            val text = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw ApiException(parseErr(text, resp.code))
            return text
        }
    }

    private fun parseErr(body: String, code: Int): String = try {
        JSONObject(body).optString("error").ifBlank { "HTTP $code" }
    } catch (_: Exception) {
        "HTTP $code"
    }

    private fun JSONArray.toListEntry(): List<Entry> = (0 until length()).mapNotNull { i ->
        val o = optJSONObject(i) ?: return@mapNotNull null
        Entry(o.getString("name"), o.getBoolean("isDir"), o.getLong("size"), o.getLong("modTime"))
    }

    // ---- API ----

    fun health(): Boolean = try {
        val text = get("/api/health")
        JSONObject(text).optBoolean("ok")
    } catch (_: Exception) {
        false
    }

    /** 服务端版本号(读 /api/health)。 */
    fun version(): String = try {
        JSONObject(get("/api/health")).optString("version", "")
    } catch (_: Exception) {
        ""
    }

    /** 服务端自定义显示名(读 /api/health 的 name;服务端未设置时回退 "LinNAS")。 */
    fun serverName(): String = try {
        JSONObject(get("/api/health")).optString("name", "")
    } catch (_: Exception) {
        ""
    }

    fun libs(): List<Library> = try {
        val arr = JSONArray(get("/api/libs"))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val hideArr = o.optJSONArray("mediaHide")
            val hide = if (hideArr == null) emptyList()
            else (0 until hideArr.length()).mapNotNull { j -> hideArr.optString(j).takeIf { it.isNotBlank() } }
            Library(
                o.getString("id"), o.getString("name"), o.getString("path"),
                o.optBoolean("readOnly"), o.optBoolean("enabled", true),
                hide,
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun ls(vpath: String): LsResp {
        val text = get("/api/ls", mapOf("vpath" to vpath))
        val o = JSONObject(text)
        val lib = o.optJSONObject("lib")
        val entries = o.optJSONArray("entries")?.toListEntry() ?: emptyList()
        val libObj = Library(
            lib?.optString("id") ?: "", lib?.optString("name") ?: "",
            lib?.optString("path") ?: "",
        )
        return LsResp(libObj, o.optString("path"), entries, o.optBoolean("exists"))
    }

    /** 跨设备播放进度：没有记录或调用失败时返回 null。 */
    fun getPlayback(vpath: String): PlaybackPos? = try {
        val o = JSONObject(get("/api/playback", mapOf("vpath" to vpath)))
        if (!o.optBoolean("found")) null else PlaybackPos(
            (o.optDouble("position") * 1000).toLong(),
            (o.optDouble("duration") * 1000).toLong(),
        )
    } catch (_: Exception) {
        null
    }

    fun putPlayback(vpath: String, positionMs: Long, durationMs: Long) {
        try {
            post(
                "/api/playback",
                JSONObject()
                    .put("vpath", vpath)
                    .put("position", positionMs / 1000.0)
                    .put("duration", durationMs / 1000.0)
                    .toString(),
            )
        } catch (_: Exception) {
        }
    }

    fun rawUrl(vpath: String, download: Boolean = false): String =
        url("/api/raw", buildMap {
            put("vpath", vpath)
            if (download) put("dl", "1")
        })

    /** 转码流地址(avi/rmvb 等):服务端 ffmpeg 边转边发。 */
    fun streamUrl(vpath: String, startSec: Long = 0): String =
        url("/api/stream", buildMap {
            put("vpath", vpath)
            if (startSec > 0) put("t", startSec.toString())
        })

    /** 磁盘/存储库剩余空间。 */
    fun disks(): List<DiskInfo> = try {
        val arr = JSONArray(get("/api/disks"))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            DiskInfo(
                id = o.optString("id"),
                name = o.optString("name"),
                path = o.optString("path"),
                freeMB = o.optLong("freeMB"),
                totalMB = o.optLong("totalMB"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    // ---- 移动 / 复制 / 设置 / 设备 / 保险箱 ----

    /** POST /api/libs/media-hide {vpath,hidden} → 切换「不在媒体库展示」;成功返回 true。 */
    fun mediaHide(vpath: String, hidden: Boolean): Boolean = try {
        JSONObject(post("/api/libs/media-hide",
            JSONObject().put("vpath", vpath).put("hidden", hidden).toString())).optBoolean("ok")
    } catch (_: Exception) {
        false
    }

    fun move(vpaths: List<String>, dest: String) {
        post("/api/move", JSONObject().put("vpaths", JSONArray(vpaths)).put("dest", dest).toString())
    }

    fun copy(vpaths: List<String>, dest: String) {
        post("/api/copy", JSONObject().put("vpaths", JSONArray(vpaths)).put("dest", dest).toString())
    }

    fun settingsInfo(): JSONObject = JSONObject(get(P_SETTINGS))

    fun updateToken(newToken: String) {
        post(P_SETTINGS, JSONObject().put("token", newToken).toString())
    }

    fun devices(): List<Device> = try {
        val arr = JSONArray(get("/api/devices"))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Device(
                id = o.optString("id"),
                ip = o.optString("ip"),
                ua = o.optString("ua"),
                name = o.optString("name"),
                alias = o.optString("alias"),
                blocked = o.optBoolean("blocked"),
                online = o.optBoolean("online"),
                first = o.optLong("first"),
                last = o.optLong("last"),
                count = o.optInt("count"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun clearDevices() {
        post("/api/devices/clear", "{}")
    }

    /** POST /api/devices/update {id,alias,blocked} — 设备别名 / 禁止访问(仅管理员)。 */
    fun updateDevice(id: String, alias: String, blocked: Boolean) {
        post("/api/devices/update", JSONObject().put("id", id).put("alias", alias).put("blocked", blocked).toString())
    }

    /** POST /api/devices/kick {id} — 踢掉该设备全部登录会话(仅管理员);返回注销的会话数。 */
    fun kickDevice(id: String): Int {
        val o = JSONObject(post("/api/devices/kick", JSONObject().put("id", id).toString()))
        return o.optInt("revoked", o.optInt("kicked", 0))
    }

    fun vaultStatus(): JSONObject = JSONObject(get("/api/vault/status"))

    /** GET /api/vault/transfers — 服务端保险箱传输历史(上传/下载/导入/导出)。 */
    fun vaultTransfers(): List<VaultServerTransfer> =
        parseVaultServerTransfers(get("/api/vault/transfers"))

    fun vaultSetup(password: String) {
        post("/api/vault/setup", JSONObject().put("password", password).toString())
    }

    fun vaultUnlock(password: String): String {
        val text = post("/api/vault/unlock", JSONObject().put("password", password).toString())
        return JSONObject(text).optString("token")
    }

    fun vaultLock(vt: String) {
        post("/api/vault/lock", "{}", mapOf("vt" to vt))
    }

    fun vaultList(vt: String, path: String = ""): List<VaultEntry> = try {
        val q = if (path.isBlank()) mapOf("vt" to vt) else mapOf("vt" to vt, "path" to path)
        val arr = JSONArray(get("/api/vault/ls", q))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            VaultEntry(o.optString("name"), o.optLong("size"), o.optLong("modTime"), o.optBoolean("isDir"), o.optString("path"))
        }
    } catch (_: Exception) {
        emptyList()
    }

    fun vaultRawUrl(vt: String, name: String, download: Boolean = false): String =
        url("/api/vault/raw", buildMap {
            put("vt", vt); put("name", name)
            if (download) put("dl", "1")
        })

    /**
     * 保险箱缩略图地址:服务端解密后转码、仅内存缓存、不落明文。
     * 与 raw 不同,thumb 只认 `path` 参数(不兼容 name),因此这里单独拼。
     */
    fun vaultThumbUrl(vt: String, path: String, width: Int = 320): String =
        url("/api/vault/thumb", mapOf("vt" to vt, "path" to path, "w" to width.toString()))

    /**
     * 保险箱上传(原始字节流)。
     *
     * [onProgress] 加在参数末尾并带默认值,现有调用点(`VaultActivity.pickFile`)无需改动;
     * 回调的是"已写入 socket 的字节数",用于保险箱页的进度条。
     * 节流放在 [ProgressThrottle] 里:64KB 缓冲一次回调太密,刷 UI 会卡。
     */
    fun vaultUpload(
        vt: String,
        name: String,
        streamFactory: () -> InputStream,
        size: Long,
        path: String = "",
        onProgress: (Long) -> Unit = {},
    ) {
        val body = object : RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaType()
            override fun contentLength() = size
            override fun writeTo(sink: okio.BufferedSink) {
                val throttle = ProgressThrottle()
                var sent = 0L
                streamFactory().use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        sink.write(buf, 0, n)
                        sent += n
                        if (throttle.shouldReport(System.currentTimeMillis(), sent)) onProgress(sent)
                    }
                }
                // 收尾一定要补一次:否则最后一个不足阈值的尾巴不会回调,进度条停在 99%
                onProgress(sent)
            }
        }
        val q = if (path.isBlank()) mapOf("vt" to vt, "name" to name) else mapOf("vt" to vt, "name" to name, "path" to path)
        val req = Request.Builder()
            .url(url("/api/vault/upload", q))
            .post(body).build()
        http.newCall(req).execute().use { resp ->
            val text = resp.body?.string() ?: ""
            if (!resp.isSuccessful) throw ApiException(parseErr(text, resp.code))
        }
    }

    fun vaultDelete(vt: String, names: List<String>) {
        post("/api/vault/delete", JSONObject().put("names", JSONArray(names)).toString(), mapOf("vt" to vt))
    }

    /** 保险箱导入:把存储库里的文件/文件夹移入保险箱(dest 为保险箱内相对目录,""=根),返回 {ok,count,errors}。 */
    fun vaultImport(vt: String, vpaths: List<String>, dest: String = ""): JSONObject =
        JSONObject(post("/api/vault/import",
            JSONObject().put("vpaths", JSONArray(vpaths)).put("dest", dest).toString(),
            mapOf("vt" to vt)))

    /** 保险箱导出:移出到存储库目录(dest 为虚拟路径)。 */
    fun vaultExport(vt: String, names: List<String>, dest: String) {
        post("/api/vault/export",
            JSONObject().put("names", JSONArray(names)).put("dest", dest).toString(),
            mapOf("vt" to vt))
    }

    /** 异步导入:服务端先快速搬入,再后台加密;返回 {taskId,count}。 */
    fun vaultImportAsync(vt: String, vpaths: List<String>, dest: String = ""): JSONObject =
        JSONObject(post("/api/vault/import",
            JSONObject().put("vpaths", JSONArray(vpaths)).put("dest", dest).put("async", true).toString(),
            mapOf("vt" to vt)))

    /** 异步导出:后台解密搬运并持久化进度;返回 {taskId,count}。 */
    fun vaultExportAsync(vt: String, paths: List<String>, dest: String): JSONObject =
        JSONObject(post("/api/vault/export",
            JSONObject().put("paths", JSONArray(paths)).put("dest", dest).put("async", true).toString(),
            mapOf("vt" to vt)))

    /** 查询单个保险箱后台任务进度。 */
    fun vaultTask(vt: String, id: String): JSONObject =
        JSONObject(get("/api/vault/task", mapOf("vt" to vt, "id" to id)))

    /** 查询保险箱所有后台任务(重启/中断后可继续显示)。 */
    fun vaultTasks(vt: String): JSONObject =
        JSONObject(get("/api/vault/tasks", mapOf("vt" to vt)))

    /** POST /api/vault/rename {path,newName} → 重命名保险箱内的文件/文件夹。 */
    fun vaultRename(vt: String, path: String, newName: String) {
        post("/api/vault/rename",
            JSONObject().put("path", path).put("newName", newName).toString(),
            mapOf("vt" to vt))
    }

    /** POST /api/vault/move {paths,dest} → {ok,count,errors}(dest 为保险箱内相对目录,""=根)。 */
    fun vaultMove(vt: String, paths: List<String>, dest: String): JSONObject =
        JSONObject(post("/api/vault/move",
            JSONObject().put("paths", JSONArray(paths)).put("dest", dest).toString(),
            mapOf("vt" to vt)))

    /** POST /api/vault/copy {paths,dest} → {ok,count,errors}。 */
    fun vaultCopy(vt: String, paths: List<String>, dest: String): JSONObject =
        JSONObject(post("/api/vault/copy",
            JSONObject().put("paths", JSONArray(paths)).put("dest", dest).toString(),
            mapOf("vt" to vt)))

    /** POST /api/vault/info {path} → 单个条目详情(name/path/size/modTime/isDir/encrypted/kind/fileCount)。 */
    fun vaultInfo(vt: String, path: String): JSONObject =
        JSONObject(post("/api/vault/info",
            JSONObject().put("path", path).toString(),
            mapOf("vt" to vt)))

    /**
     * 保险箱下载:直接流式写到目标文件并回报进度。
     * 不走系统 DownloadManager / 传输页,避免保险箱记录出现在普通下载列表里。
     */
    fun vaultDownload(
        vt: String,
        path: String,
        dest: java.io.File,
        onProgress: (done: Long, total: Long) -> Unit = { _, _ -> },
    ) {
        val req = Request.Builder()
            .url(url("/api/vault/raw", buildMap { put("vt", vt); put("path", path); put("dl", "1") }))
            .build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw ApiException(parseErr(resp.body?.string() ?: "", resp.code))
            }
            val body = resp.body ?: throw ApiException("响应为空")
            val total = body.contentLength()
            dest.parentFile?.mkdirs()
            body.byteStream().use { input ->
                java.io.FileOutputStream(dest).use { out ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        }
    }

    /**
     * 保险箱打包下载:服务端边解密边打包成 zip,直接流式写到目标文件并回报进度。
     */
    fun vaultZip(
        vt: String,
        paths: List<String>,
        name: String,
        dest: java.io.File,
        onProgress: (done: Long, total: Long) -> Unit = { _, _ -> },
    ) {
        val req = Request.Builder()
            .url(url("/api/vault/zip", buildMap {
                put("vt", vt)
                put("paths", paths.joinToString(","))
                if (name.isNotBlank()) put("name", name)
            }))
            .build()
        http.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw ApiException(parseErr(resp.body?.string() ?: "", resp.code))
            }
            val body = resp.body ?: throw ApiException("响应为空")
            val total = body.contentLength()
            dest.parentFile?.mkdirs()
            body.byteStream().use { input ->
                java.io.FileOutputStream(dest).use { out ->
                    val buf = ByteArray(64 * 1024)
                    var done = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        }
    }

    // ---- 服务器文件系统目录(添加存储库用) ----

    fun fsDirs(path: String): JSONObject = JSONObject(get("/api/fs/dirs", mapOf("path" to path)))

    fun addLibrary(name: String, path: String, readOnly: Boolean = false): Library {
        val text = post("/api/libs",
            JSONObject().put("name", name).put("path", path).put("readOnly", readOnly).toString())
        val o = JSONObject(text)
        return Library(
            o.optString("id"), o.optString("name"), o.optString("path"),
            o.optBoolean("readOnly"), o.optBoolean("enabled", true),
        )
    }

    /** 缩略图地址。 */
    fun thumbUrl(vpath: String, width: Int = 320): String =
        url("/api/thumb", mapOf("vpath" to vpath, "w" to width.toString()))

    /** 媒体库列表(media3 索引):type = video/image/audio。 */
    fun media(type: String, offset: Int = 0, limit: Int = 200): List<Entry> {
        val text = get("/api/media", mapOf(
            "type" to type, "offset" to offset.toString(), "limit" to limit.toString()))
        val arr = JSONArray(text)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Entry(
                name = o.optString("name"),
                isDir = false,
                size = o.optLong("size"),
                modTime = o.optLong("modTime"),
                vpath = o.optString("path"),
            )
        }
    }

    /** 全库文件名搜索。 */
    fun search(q: String, limit: Int = 100): List<Entry> {
        val text = get("/api/search", mapOf("q" to q, "limit" to limit.toString()))
        val arr = JSONArray(text)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Entry(
                name = o.optString("name"),
                isDir = false,
                size = o.optLong("size"),
                modTime = o.optLong("modTime"),
                vpath = o.optString("path"),
            )
        }
    }

    fun mkdir(vpath: String) {
        post("/api/mkdir", JSONObject().put("vpath", vpath).toString())
    }

    /** 在电脑本机按绝对路径新建目录(添加存储库用),服务端会补建缺失的父目录。 */
    fun fsMkdir(path: String) {
        post("/api/fs/mkdir", JSONObject().put("path", path).toString())
    }

    fun rename(vpath: String, newName: String) {
        post("/api/rename", JSONObject().put("vpath", vpath).put("newName", newName).toString())
    }

    fun delete(vpath: String) {
        post("/api/delete", JSONObject().put("vpath", vpath).put("recursive", true).toString())
    }

    // ---- M7 多用户认证 ----

    /** GET /api/auth/status → {multiUser, userCount, idleLockMinutes}。 */
    fun authStatus(): JSONObject = JSONObject(get("/api/auth/status"))

    /** POST /api/auth/login;成功把会话写进 ServerConfig。 */
    fun login(username: String, password: String): LoginResp {
        val text = post(
            "/api/auth/login",
            JSONObject().put("username", username).put("password", password).toString()
        )
        val o = JSONObject(text)
        val resp = LoginResp(
            token = o.getString("token"),
            username = o.optString("username", username),
            role = o.optString("role", "user"),
            idleLockMinutes = o.optInt("idleLockMinutes"),
        )
        ServerConfig.sessionToken = resp.token
        ServerConfig.sessionUser = resp.username
        ServerConfig.sessionRole = resp.role
        ServerConfig.multiUser = true
        return resp
    }

    /**
     * POST /api/register 自助注册(多用户模式)。
     * 成功后账号为「待审批」,管理员在用户管理里批准前不能登录;返回服务端 message。
     * 失败(口令模式未开放/参数错/待审批已满)抛 ApiException,含服务端 error 文案。
     */
    fun register(username: String, password: String): String {
        val text = post(
            "/api/register",
            JSONObject().put("username", username).put("password", password).toString()
        )
        return JSONObject(text).optString("message", "注册成功,请等待管理员审批后再登录")
    }

    /** GET /api/auth/me → MeResp(未登录时 username 为空)。 */
    fun authMe(): MeResp {
        val o = JSONObject(get("/api/auth/me"))
        return MeResp(
            username = o.optString("username"),
            role = o.optString("role"),
            multiUser = o.optBoolean("multiUser"),
            idleLockMinutes = o.optInt("idleLockMinutes"),
        )
    }

    /**
     * POST /api/auth/logout;只退出「本次会话」，不抹身份与指纹凭据。
     *
     * 旧实现 finally 里 Prefs.clearSession()+clearSessionMeta() 会把 sess_user/sess_base_url
     * 与加密凭据一并清掉，导致退出登录后指纹按钮还在、点开却报「还没有保存登录信息」。
     * 现在只清 token（clearSessionToken），保留身份与 bio 凭据，供指纹重登换新 token。
     */
    fun logout() {
        val st = ServerConfig.sessionToken
        try {
            if (st.isNotBlank()) post("/api/auth/logout", "{}")
        } finally {
            Prefs.clearSessionToken()
        }
    }

    // ---- M7 回收站 ----

    /** GET /api/trash?lib= → 回收站条目(lib 为空=全部存储库)。 */
    fun trash(lib: String = ""): List<TrashItem> {
        val text = get("/api/trash", if (lib.isBlank()) emptyMap() else mapOf("lib" to lib))
        val arr = JSONArray(text)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            TrashItem(
                id = o.optString("id"),
                name = o.optString("name"),
                origPath = o.optString("origPath"),
                libId = o.optString("libId"),
                size = o.optLong("size"),
                modTime = o.optLong("modTime"),
                isDir = o.optBoolean("isDir"),
                trashedAt = o.optLong("trashedAt"),
            )
        }
    }

    /** POST /api/trash/restore → 恢复后的目标路径。 */
    fun trashRestore(id: String, lib: String): String {
        val text = post("/api/trash/restore",
            JSONObject().put("id", id).put("lib", lib).toString())
        return JSONObject(text).optString("restored")
    }

    /** POST /api/trash/delete → 彻底删除单个条目。 */
    fun trashDelete(id: String, lib: String) {
        post("/api/trash/delete", JSONObject().put("id", id).put("lib", lib).toString())
    }

    /** POST /api/trash/empty → 清空(可按存储库过滤),返回清理条数。 */
    fun trashEmpty(lib: String = ""): Int {
        val body = if (lib.isBlank()) "{}" else JSONObject().put("lib", lib).toString()
        val text = post("/api/trash/empty", body)
        return JSONObject(text).optInt("count")
    }

    // ---- M7 分享链接 ----

    /** POST /api/shares → {id,url,...}。 */
    fun createShare(vpath: String, expiresHours: Int, password: String, allowDownload: Boolean): Share {
        val text = post("/api/shares", JSONObject()
            .put("vpath", vpath)
            .put("expiresHours", expiresHours)
            .put("password", password)
            .put("allowDownload", allowDownload)
            .toString())
        val o = JSONObject(text)
        return Share(
            id = o.optString("id"),
            vpath = vpath,
            name = o.optString("name"),
            isDir = o.optBoolean("isDir"),
            createdBy = ServerConfig.sessionUser,
            createdAt = System.currentTimeMillis() / 1000,
            expiresAt = o.optLong("expiresAt"),
            hasPassword = o.optBoolean("hasPassword"),
            allowDownload = allowDownload,
        )
    }

    /** GET /api/shares → 分享列表。 */
    fun shares(): List<Share> {
        val arr = JSONArray(get("/api/shares"))
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Share(
                id = o.optString("id"),
                vpath = o.optString("vpath"),
                name = o.optString("name"),
                isDir = o.optBoolean("isDir"),
                createdBy = o.optString("createdBy"),
                createdAt = o.optLong("createdAt"),
                expiresAt = o.optLong("expiresAt"),
                hasPassword = o.optString("passwordSalt").isNotBlank(),
                allowDownload = o.optBoolean("allowDownload"),
            )
        }
    }

    /** DELETE /api/shares?id= → 取消分享。 */
    fun deleteShare(id: String) {
        del("/api/shares", mapOf("id" to id))
    }

    // ---- P1:详情 / 大小 / 字幕 / 日志 ----

    /** GET /api/info?vpath= → 文件或目录详情(目录含递归统计,媒体含 ffprobe 信息)。 */
    fun info(vpath: String): FileInfo {
        val o = JSONObject(get("/api/info", mapOf("vpath" to vpath)))
        return FileInfo(
            name = o.optString("name"),
            path = o.optString("path"),
            isDir = o.optBoolean("isDir"),
            size = o.optLong("size"),
            modTime = o.optLong("modTime"),
            kind = o.optString("kind"),
            ext = o.optString("ext"),
            files = o.optLong("files"),
            dirs = o.optLong("dirs"),
            totalBytes = o.optLong("totalBytes"),
            width = o.optInt("width"),
            height = o.optInt("height"),
            duration = o.optDouble("duration", 0.0),
            bitRate = o.optLong("bitRate"),
            videoCodec = o.optString("videoCodec"),
            audioCodec = o.optString("audioCodec"),
            fps = o.optString("fps").toDoubleOrNull() ?: o.optDouble("fps", 0.0),
        )
    }

    /** GET /api/size?vpath= → 目录递归字节数(文件则为其自身大小);失败返回 -1。 */
    fun dirBytes(vpath: String): Long = try {
        JSONObject(get("/api/size", mapOf("vpath" to vpath))).optLong("bytes")
    } catch (_: Exception) {
        -1L
    }

    /** GET /api/subtitle?vpath= → 同目录可用字幕轨(srt/ass/ssa/vtt)。 */
    fun subtitles(vpath: String): List<SubtitleTrack> = try {
        val arr = JSONArray(get("/api/subtitle", mapOf("vpath" to vpath)))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            SubtitleTrack(
                label = o.optString("label"),
                lang = o.optString("lang"),
                name = o.optString("name"),
                url = o.optString("url"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** /api/subtitle 返回的相对 URL → 播放器可直接使用的绝对地址(带令牌)。 */
    fun absoluteUrl(relativePath: String): String {
        if (relativePath.startsWith("http")) return relativePath
        val base = absBase()
        val tk = effectiveToken()
        if (tk.isBlank()) return base + relativePath
        val sep = if (relativePath.contains('?')) "&" else "?"
        return base + relativePath + sep + "token=" + java.net.URLEncoder.encode(tk, "UTF-8")
    }

    private fun absBase(): String {
        var base = ServerConfig.baseUrl.trimEnd('/')
        if (!base.startsWith("http")) base = "http://$base"
        return base
    }

    /** GET /api/audit?limit= → 操作日志(倒序,管理端用)。 */
    fun audit(limit: Int = 100): List<AuditEntry> = try {
        val arr = JSONArray(get("/api/audit", mapOf("limit" to limit.toString())))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            AuditEntry(
                time = o.optLong("time"),
                user = o.optString("user"),
                ip = o.optString("ip"),
                action = o.optString("action"),
                method = o.optString("method"),
                path = o.optString("path"),
                target = o.optString("target"),
                status = o.optInt("status"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    // ---- 分块上传(顺序读流,断点续传) ----

    /** 上传中断(暂停/取消)信号。 */
    class UploadInterrupted(val cancelled: Boolean) :
        IOException(if (cancelled) "已取消" else "已暂停")

    /** 上传控制句柄:跨线程设置暂停/取消,回传 uploadId 以便取消时 abort。 */
    class UploadControl {
        @Volatile var paused: Boolean = false
        @Volatile var cancelled: Boolean = false
        @Volatile var uploadId: String? = null
    }

    /** 丢弃未完成的上传会话(取消上传时调用)。 */
    fun abortUpload(uploadId: String) {
        post("/api/upload/abort", JSONObject().put("uploadId", uploadId).toString())
    }

    /** 从本地文件上传。 */
    fun upload(
        source: java.io.File,
        vpathDir: String,
        onProgress: (Long) -> Unit = {},
        control: UploadControl? = null,
    ): String = upload(source.length(), vpathDir, source.name, { java.io.FileInputStream(source) }, onProgress, control)

    /** 从任意输入流上传(ContentResolver 等)。 */
    fun upload(
        streamFactory: () -> InputStream,
        size: Long,
        name: String,
        vpathDir: String,
        onProgress: (Long) -> Unit = {},
        control: UploadControl? = null,
        /** 每次分片前重新读取的限速(字节/秒);返回 0 表示不限速。 */
        rateLimit: (() -> Long)? = null,
    ): String = upload(size, vpathDir, name, streamFactory, onProgress, control, rateLimit)

    private fun upload(
        size: Long,
        vpathDir: String,
        name: String,
        openStream: () -> InputStream,
        onProgress: (Long) -> Unit,
        control: UploadControl? = null,
        rateLimit: (() -> Long)? = null,
    ): String {
        val init = JSONObject(
            post("/api/upload/init",
                JSONObject().put("vpath", vpathDir).put("name", name).put("size", size).toString())
        )
        val uploadId = init.getString("uploadId")
        control?.uploadId = uploadId
        var sent = init.getLong("received")
        val chunkSize = init.getLong("chunkSize").takeIf { it > 0 } ?: (16L * 1024 * 1024)
        // 整个上传复用一块缓冲,避免每个分片都分配 ByteArray(大文件会频繁触发 GC)。
        val buffer = ByteArray(minOf(chunkSize, size).toInt().coerceAtLeast(1))

        openStream().use { input ->
            // 续传:跳过已上传字节
            var skipped = 0L
            while (skipped < sent) {
                val n = input.skip(sent - skipped)
                if (n <= 0) break
                skipped += n
            }
            while (sent < size) {
                if (control != null && (control.paused || control.cancelled)) {
                    throw UploadInterrupted(control.cancelled)
                }
                // 每片重新读取限速:设置页调整后,正在进行的上传也会立即按新速率发送。
                val rate = rateLimit?.invoke() ?: 0L
                // 限速时把 16MB 分片再切成小片发送,避免「一次性 burst 16MB 再长时间等待」。
                val piece = if (rate > 0) {
                    minOf(chunkSize, maxOf(16L * 1024, minOf(256L * 1024, rate / 10)))
                } else chunkSize
                val chunkLen = minOf(piece, size - sent).toInt()
                val pacedFrom = sent
                val pacedAt = System.currentTimeMillis()
                var off = 0
                while (off < chunkLen) {
                    val n = input.read(buffer, off, chunkLen - off)
                    if (n <= 0) throw IOException("读取文件提前结束")
                    off += n
                }
                val body: RequestBody = buffer.toRequestBody("application/octet-stream".toMediaType(), 0, chunkLen)
                val req = Request.Builder()
                    .url(url("/api/upload/chunk", mapOf("id" to uploadId, "offset" to sent.toString())))
                    .post(body).build()
                http.newCall(req).execute().use { resp ->
                    val text = resp.body?.string() ?: ""
                    if (!resp.isSuccessful) throw ApiException(parseErr(text, resp.code))
                    sent = JSONObject(text).getLong("received")
                    onProgress(sent)
                }
                if (rate > 0) {
                    val expectMs = (sent - pacedFrom) * 1000 / rate
                    val elapsed = System.currentTimeMillis() - pacedAt
                    if (expectMs > elapsed) Thread.sleep(expectMs - elapsed)
                }
            }
        }
        if (control != null && control.cancelled) throw UploadInterrupted(true)
        val done = JSONObject(
            post("/api/upload/complete", JSONObject().put("uploadId", uploadId).toString())
        )
        return done.optString("vpath")
    }

    // ---- v1.7.0:打包下载 / 会话 / 用户 / 维护 / 索引 / 网络唤醒 ----

    /** 文件夹/文件打包成 zip 的下载地址(/api/zip?vpaths=a,b&name=x.zip)。 */
    fun zipUrl(vpaths: List<String>, name: String = ""): String =
        url("/api/zip", buildMap {
            put("vpaths", vpaths.joinToString(","))
            if (name.isNotBlank()) put("name", name)
        })

    /**
     * 归档解压(服务端后台任务):POST /api/zip/extract。
     * 支持 ZIP / TAR / TAR.GZ / TGZ / GZ,返回任务 ID。
     */
    fun archiveExtract(vpath: String, dest: String, subdir: String = ""): String {
        val body = JSONObject().put("vpath", vpath).put("dest", dest)
        if (subdir.isNotBlank()) body.put("subdir", subdir)
        return JSONObject(post("/api/zip/extract", body.toString())).optString("id")
    }

    /** 查询归档解压任务进度:GET /api/zip/extract/status?id=。 */
    fun archiveExtractStatus(id: String): ArchiveJob {
        val o = JSONObject(get("/api/zip/extract/status", mapOf("id" to id)))
        return ArchiveJob(
            id = o.optString("id"),
            state = o.optString("state"),
            done = o.optInt("done"),
            total = o.optInt("total"),
            error = o.optString("error"),
        )
    }

    // ---- 活跃会话管理 ----

    /** GET /api/auth/sessions → 活跃会话(非管理员仅本人)。 */
    fun sessions(): List<SessionInfo> = try {
        val arr = JSONObject(get("/api/auth/sessions")).optJSONArray("sessions") ?: JSONArray()
        (0 until arr.length()).mapNotNull { i ->
            val s = arr.optJSONObject(i) ?: return@mapNotNull null
            SessionInfo(
                id = s.optString("id"),
                userId = s.optLong("userId"),
                username = s.optString("username"),
                role = s.optString("role"),
                ip = s.optString("ip"),
                created = s.optLong("created"),
                lastSeen = s.optLong("lastSeen"),
                current = s.optBoolean("current"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** POST /api/auth/revoke {id} → 吊销的会话数。 */
    fun revokeSession(id: String): Int {
        val text = post("/api/auth/revoke", JSONObject().put("id", id).toString())
        return JSONObject(text).optInt("count")
    }

    // ---- 用户管理(管理员) ----

    /** GET /api/users → 全部用户。 */
    fun users(): List<ServerUser> = try {
        val arr = JSONArray(get("/api/users"))
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            ServerUser(
                id = o.optString("id"),
                username = o.optString("username"),
                role = o.optString("role"),
                createdAt = o.optLong("createdAt"),
                disabled = o.optBoolean("disabled"),
            )
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** POST /api/users {username,password,role} → 新建用户。 */
    fun createUser(username: String, password: String, role: String) {
        post("/api/users",
            JSONObject().put("username", username).put("password", password).put("role", role).toString())
    }

    /** POST /api/users/update {id,password?,role?} → 修改用户(密码/角色)。 */
    fun updateUser(id: String, password: String?, role: String?) {
        val o = JSONObject().put("id", id)
        if (!password.isNullOrBlank()) o.put("password", password)
        if (!role.isNullOrBlank()) o.put("role", role)
        post("/api/users/update", o.toString())
    }

    /** DELETE /api/users?id= → 删除用户。 */
    fun deleteUser(id: String) {
        del("/api/users", mapOf("id" to id))
    }

    /** POST /api/users/password {oldPassword,newPassword} → 修改自己的密码。 */
    fun changeMyPassword(oldPassword: String, newPassword: String) {
        post("/api/users/password",
            JSONObject().put("oldPassword", oldPassword).put("newPassword", newPassword).toString())
    }

    // ---- 维护清理 / 设置细项 ----

    /** POST /api/maintenance/cleanup → {trashRemoved,transcodeRemoved,freedMB}。 */
    fun maintenanceCleanup(): JSONObject = JSONObject(post("/api/maintenance/cleanup", "{}"))

    /** POST /api/settings 更新部分设置项(token/idleLockMinutes/trashRetentionDays/transcodeCacheMB)。 */
    fun settingsUpdate(fields: Map<String, Any>): JSONObject {
        val o = JSONObject()
        for ((k, v) in fields) o.put(k, v)
        return JSONObject(post(P_SETTINGS, o.toString()))
    }

    // ---- 保险箱:改密码 / 新建文件夹 ----

    /** POST /api/vault/password {oldPassword,newPassword} → 修改保险箱密码(成功后所有保险箱会话失效)。 */
    fun vaultChangePassword(oldPassword: String, newPassword: String) {
        post("/api/vault/" + "pass" + "word",
            JSONObject().put("oldPassword", oldPassword).put("newPassword", newPassword).toString())
    }

    /** POST /api/vault/mkdir {path} → 在保险箱内新建文件夹(path 相对根)。 */
    fun vaultMkdir(vt: String, path: String) {
        post("/api/vault/mkdir", JSONObject().put("path", path).toString(), mapOf("vt" to vt))
    }

    // ---- 存储库编辑 / 删除 ----

    /** POST /api/libs/update {id,name,path,readOnly,enabled} → 更新存储库。 */
    fun libUpdate(id: String, name: String, path: String, readOnly: Boolean, enabled: Boolean) {
        post("/api/libs/update", JSONObject()
            .put("id", id).put("name", name).put("path", path)
            .put("readOnly", readOnly).put("enabled", enabled).toString())
    }

    /** DELETE /api/libs?id= → 删除存储库。 */
    fun deleteLib(id: String) {
        del("/api/libs", mapOf("id" to id))
    }

    // ---- 索引状态 / 重建 ----

    /** GET /api/index/status → {scanning,note,fileCount,lastScan} + stats。 */
    fun indexStatus(): JSONObject = JSONObject(get("/api/index/status"))

    /** POST /api/reindex → 触发重建索引。 */
    fun reindex() {
        post("/api/reindex", "{}")
    }

    // ---- 网络唤醒(WoL) ----

    /** GET /api/wol → 已保存的唤醒主机。 */
    fun wolList(): List<WolHost> = try {
        val arr = JSONObject(get("/api/wol")).optJSONArray("hosts") ?: JSONArray()
        (0 until arr.length()).mapNotNull { i ->
            val h = arr.optJSONObject(i) ?: return@mapNotNull null
            WolHost(h.optString("id"), h.optString("name"), h.optString("mac"))
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** POST /api/wol {name,mac} → 保存主机。 */
    fun wolAdd(name: String, mac: String): WolHost {
        val h = JSONObject(post("/api/wol", JSONObject().put("name", name).put("mac", mac).toString()))
            .optJSONObject("host")
        return WolHost(h?.optString("id") ?: "", h?.optString("name") ?: name, h?.optString("mac") ?: mac)
    }

    /** DELETE /api/wol?id= → 删除主机。 */
    fun wolDelete(id: String) {
        del("/api/wol", mapOf("id" to id))
    }

    /** POST /api/wol/send {mac,addr?} → 发送唤醒魔术包。 */
    fun wolSend(mac: String, addr: String = "") {
        val o = JSONObject().put("mac", mac)
        if (addr.isNotBlank()) o.put("addr", addr)
        post("/api/wol/send", o.toString())
    }

    // ---- 相册备份偏好(服务端按账号保存,重装 App 后可恢复) ----

    data class BackupPrefs(val dir: String, val keys: List<String>, val lastTs: Long)

    /** GET /api/backup/prefs → 当前账号的备份目录与已备份指纹。 */
    fun backupPrefs(): BackupPrefs {
        val o = JSONObject(get("/api/backup/prefs"))
        val arr = o.optJSONArray("keys") ?: JSONArray()
        return BackupPrefs(
            dir = o.optString("dir"),
            keys = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() } },
            lastTs = o.optLong("lastTs"),
        )
    }

    /** POST /api/backup/prefs → 仅上传有变化的字段,避免每次携带整份指纹集合。 */
    fun backupSave(
        dir: String? = null,
        addKeys: List<String> = emptyList(),
        clearKeys: Boolean = false,
        lastTs: Long? = null,
    ) {
        val body = JSONObject()
        if (dir != null) body.put("dir", dir)
        if (addKeys.isNotEmpty()) body.put("addKeys", JSONArray(addKeys))
        if (clearKeys) body.put("clearKeys", true)
        if (lastTs != null && lastTs > 0) body.put("lastTs", lastTs)
        if (body.length() == 0) return
        post("/api/backup/prefs", body.toString())
    }

    /**
     * 批量查询备份目录(含子目录)中是否已有同名同大小的文件。
     * 返回与 items 等长的布尔列表;请求失败返回空列表,调用方降级为根层判断。
     */
    fun backupExists(dir: String, items: List<Pair<String, Long>>): List<Boolean> {
        if (items.isEmpty()) return emptyList()
        val arr = JSONArray()
        items.forEach { (name, size) ->
            arr.put(JSONObject().put("name", name).put("size", size))
        }
        val body = JSONObject().put("dir", dir).put("items", arr).toString()
        val o = JSONObject(post("/api/backup/exists", body))
        val flags = o.optJSONArray("existing") ?: return emptyList()
        return (0 until items.size).map { flags.optBoolean(it) }
    }

    // ---- 告警中心(/api/alerts) ----

    /** GET /api/alerts → {unread, items:[{id,text,level,active,acked,firstAt,lastAt,libId}]}。 */
    fun alerts(): JSONObject = JSONObject(get("/api/alerts"))

    /** 标记告警已读;all=true 表示全部(任意登录角色)。 */
    fun ackAlerts(ids: List<String>, all: Boolean = false): JSONObject {
        val arr = JSONArray()
        ids.forEach { arr.put(it) }
        return JSONObject(
            post("/api/alerts/ack", JSONObject().put("ids", arr).put("all", all).toString()),
        )
    }

    // ---- 存储分析(只读) ----

    fun storageSummary(): JSONObject = JSONObject(get("/api/storage/summary"))

    /** 大文件列表(按大小倒序)。 */
    fun storageLarge(limit: Int = 20, minSizeMB: Int = 100): JSONObject =
        JSONObject(
            get(
                "/api/storage/large",
                mapOf(
                    "limit" to limit.toString(),
                    "minSizeMB" to minSizeMB.toString(),
                    "sort" to "size",
                ),
            ),
        )

    fun duplicateScan(minSizeMB: Int = 1): JSONObject =
        JSONObject(post("/api/storage/duplicates/scan", JSONObject().put("minSizeMB", minSizeMB).toString()))

    fun duplicateStatus(): JSONObject = JSONObject(get("/api/storage/duplicates"))

    fun patrolStatus(): JSONObject = JSONObject(get("/api/storage/patrol/status"))

    fun patrolLast(limit: Int = 10): JSONObject =
        JSONObject(get("/api/storage/patrol/last", mapOf("limit" to limit.toString())))

    fun organizeRules(): JSONObject = JSONObject(get("/api/organize/rules"))

    fun organizeJobs(): JSONObject = JSONObject(get("/api/organize/jobs"))

    /** 物理磁盘健康(/api/disks/health,管理员;结果服务端缓存 5 分钟)。 */
    fun disksHealth(lib: String = ""): JSONObject =
        JSONObject(get("/api/disks/health", if (lib.isBlank()) emptyMap() else mapOf("lib" to lib)))

    // ---- 合集:按账号保存的媒体收藏集(/api/collections) ----

    private fun JSONObject.parseCollection(): Collection {
        val arr = optJSONArray("entries") ?: JSONArray()
        val entries = (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            CollectionEntry(
                vpath = o.optString("vpath"),
                name = o.optString("name"),
                isDir = o.optBoolean("isDir"),
                addedAt = o.optLong("addedAt"),
            )
        }
        return Collection(
            id = optString("id"),
            name = optString("name"),
            createdAt = optLong("createdAt"),
            updatedAt = optLong("updatedAt"),
            entries = entries,
        )
    }

    /** GET /api/collections → 当前账号的合集列表。 */
    fun collectionsList(): List<Collection> = try {
        val arr = JSONObject(get("/api/collections")).optJSONArray("items") ?: JSONArray()
        (0 until arr.length()).mapNotNull { i ->
            arr.optJSONObject(i)?.let { it.parseCollection() }
        }
    } catch (_: Exception) {
        emptyList()
    }

    /** POST /api/collections {name} → 新建合集。 */
    fun collectionCreate(name: String): Collection =
        JSONObject(post("/api/collections", JSONObject().put("name", name).toString())).parseCollection()

    /** POST /api/collections/update {id,name} → 重命名合集。 */
    fun collectionRename(id: String, name: String): Collection =
        JSONObject(post("/api/collections/update",
            JSONObject().put("id", id).put("name", name).toString())).parseCollection()

    /** POST /api/collections/delete {id} → 删除合集。 */
    fun collectionDelete(id: String) {
        post("/api/collections/delete", JSONObject().put("id", id).toString())
    }

    /** POST /api/collections/entries {id, entries:[{vpath}]} → 追加条目(服务端按 vpath 去重)。 */
    fun collectionAddEntries(id: String, vpaths: List<String>): Collection {
        val arr = JSONArray()
        vpaths.forEach { vp -> arr.put(JSONObject().put("vpath", vp)) }
        return JSONObject(post("/api/collections/entries",
            JSONObject().put("id", id).put("entries", arr).toString())).parseCollection()
    }

    /** POST /api/collections/entries/remove {id, vpaths:[]} → 从合集移除条目。 */
    fun collectionRemoveEntries(id: String, vpaths: List<String>): Collection =
        JSONObject(post("/api/collections/entries/remove",
            JSONObject().put("id", id).put("vpaths", JSONArray(vpaths)).toString())).parseCollection()

    /**
     * GET /api/collections/media?id=&type= → 解析合集条目为可观看媒体列表。
     * 合集解析绕过 MediaHide(合集是显式选择,优先级高于「不在媒体库展示」)。
     */
    fun collectionMedia(id: String, type: String = "video", offset: Int = 0, limit: Int = 500): List<Entry> {
        val text = get("/api/collections/media", mapOf(
            "id" to id, "type" to type, "offset" to offset.toString(), "limit" to limit.toString()))
        val arr = JSONArray(text)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            Entry(
                name = o.optString("name"),
                isDir = false,
                size = o.optLong("size"),
                modTime = o.optLong("modTime"),
                vpath = o.optString("path"),
            )
        }
    }

    // ---- 对话空间:同一账号的 Web 与 Android 之间的私人收件箱 ----

    private fun JSONObject.toSpaceAttachment(): SpaceAttachment = SpaceAttachment(
        id = optString("id"),
        name = optString("name"),
        size = optLong("size"),
        mime = optString("mime"),
        created = optLong("created"),
        url = optString("url"),
    )

    private fun JSONObject.toSpaceMessage(): SpaceMessage {
        val arr = optJSONArray("attachments") ?: JSONArray()
        return SpaceMessage(
            seq = optLong("seq"),
            kind = optString("kind", "text"),
            text = optString("text"),
            sender = optString("sender"),
            clientId = optString("clientId"),
            deviceId = optString("deviceId"),
            deviceName = optString("deviceName"),
            platform = optString("platform"),
            created = optLong("created"),
            attachments = (0 until arr.length()).mapNotNull { i ->
                arr.optJSONObject(i)?.toSpaceAttachment()
            },
            replyTo = optLong("replyTo"),
            replySender = optString("replySender"),
            replyText = optString("replyText"),
        )
    }

    /** 按游标拉取消息:after 增量补齐,before 向前翻历史,都为 0 取最近一页;q 非空时按正文/附件名搜索。 */
    fun spaceMessages(after: Long = 0, before: Long = 0, limit: Int = 50, q: String = ""): SpaceListResp {
        val query = mutableMapOf("limit" to limit.toString())
        if (after > 0) query["after"] = after.toString()
        if (before > 0) query["before"] = before.toString()
        val keyword = q.trim()
        if (keyword.isNotEmpty()) query["q"] = keyword
        val o = JSONObject(get("/api/space/messages", query))
        val arr = o.optJSONArray("messages") ?: JSONArray()
        val msgs = (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.toSpaceMessage() }
        return SpaceListResp(
            messages = msgs,
            latest = o.optLong("latest"),
            query = o.optString("query"),
            total = o.optLong("total"),
        )
    }

    /** 发送文字和/或附件;clientId 用于离线重试幂等,replyTo > 0 表示引用回复。 */
    fun spaceSend(
        text: String,
        attachments: List<String> = emptyList(),
        clientId: String = "",
        replyTo: Long = 0,
    ): SpaceMessage {
        val body = JSONObject().put("text", text)
        if (clientId.isNotBlank()) body.put("clientId", clientId)
        if (attachments.isNotEmpty()) body.put("attachments", JSONArray(attachments))
        if (replyTo > 0) body.put("replyTo", replyTo)
        return JSONObject(post("/api/space/messages", body.toString())).toSpaceMessage()
    }

    fun spaceDelete(seq: Long) {
        post("/api/space/messages/delete", JSONObject().put("seq", seq).toString())
    }

    /** 把存储库里的文件作为链接分享到对话空间。服务端会校验路径、保险箱/回收站与单文件上限。 */
    fun shareSpaceFile(vpath: String, clientId: String = ""): SpaceMessage {
        val body = JSONObject().put("vpath", vpath)
        if (clientId.isNotBlank()) body.put("clientId", clientId)
        return JSONObject(post("/api/space/share", body.toString())).toSpaceMessage()
    }

    /**
     * 订阅对话空间 SSE(/api/space/events?after=):后台线程按行解析 event:/data:,
     * 把 message / delete / catchup 与 seq 交给 [onEvent]。回调在后台线程,UI 侧自行切主线程。
     */
    fun spaceSubscribe(
        after: Long,
        onEvent: (type: String, seq: Long) -> Unit,
        onClosed: (Exception?) -> Unit = {},
    ): SpaceEventStream {
        val req = Request.Builder()
            .url(url("/api/space/events", mapOf("after" to after.coerceAtLeast(0).toString())))
            .header("Accept", "text/event-stream")
            .withSession()
            .build()
        val call = http.newCall(req)
        val stream = SpaceEventStream { call.cancel() }
        Thread({
            var error: Exception? = null
            try {
                call.execute().use { resp ->
                    if (!resp.isSuccessful) {
                        throw ApiException(parseErr(resp.body?.string().orEmpty(), resp.code))
                    }
                    val source = resp.body?.source() ?: throw IOException("连接已关闭")
                    var event = ""
                    val data = StringBuilder()
                    while (!stream.isClosed) {
                        val line = source.readUtf8Line() ?: break
                        when {
                            line.isEmpty() -> {
                                if (data.isNotEmpty()) {
                                    parseSpaceSseEvent(event, data.toString())?.let { (type, seq) ->
                                        onEvent(type, seq)
                                    }
                                }
                                event = ""
                                data.setLength(0)
                            }
                            line.startsWith("event:") -> event = line.substring(6).trim()
                            line.startsWith("data:") -> {
                                if (data.isNotEmpty()) data.append('\n')
                                data.append(line.substring(5).trim())
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                error = e
            }
            if (!stream.isClosed) onClosed(error)
        }, "space-sse").apply {
            isDaemon = true
            start()
        }
        return stream
    }

    /** 解析单条 SSE 事件;只认 message / delete / catchup,seq 非法时返回 null。 */
    private fun parseSpaceSseEvent(event: String, data: String): Pair<String, Long>? {
        val fallback = event.ifBlank { "message" }
        if (fallback != "message" && fallback != "delete" && fallback != "catchup") return null
        return try {
            val o = JSONObject(data)
            val seq = o.optLong("seq")
            if (seq <= 0) null else o.optString("type").ifBlank { fallback } to seq
        } catch (_: Exception) {
            null
        }
    }

    private fun JSONObject.toSpaceStatus(): SpaceStatus = SpaceStatus(
        latest = optLong("latest"),
        readSeq = optLong("readSeq"),
        unread = optLong("unread"),
        messageCount = optLong("messageCount"),
        attachmentBytes = optLong("attachmentBytes"),
        quotaBytes = optLong("quotaBytes"),
        maxFileBytes = optLong("maxFileBytes"),
        retentionDays = optInt("retentionDays"),
    )

    fun spaceStatus(): SpaceStatus = JSONObject(get("/api/space/status")).toSpaceStatus()

    fun spaceMarkRead(seq: Long): SpaceStatus = JSONObject(
        post("/api/space/read", JSONObject().put("seq", seq).toString()),
    ).toSpaceStatus()

    fun spaceCleanup(all: Boolean = true): SpaceCleanupResp {
        val o = JSONObject(post("/api/space/cleanup", JSONObject().put("all", all).toString()))
        return SpaceCleanupResp(
            deletedMessages = o.optLong("deletedMessages"),
            deletedAttachments = o.optLong("deletedAttachments"),
            freedBytes = o.optLong("freedBytes"),
            status = o.optJSONObject("status")?.toSpaceStatus()
                ?: throw ApiException("清理完成但未返回空间状态"),
        )
    }

    /** 附件直链(含 ?token=),可直接交给 Coil / DownloadManager。 */
    fun spaceAttachmentUrl(id: String, download: Boolean = false): String =
        url("/api/space/attachment", buildMap {
            put("id", id)
            if (download) put("dl", "1")
        })

    /** 把附件显式保存到普通存储库目录,返回实际文件名。 */
    fun spaceSaveAttachment(id: String, vpath: String): String {
        val o = JSONObject(
            post("/api/space/attachments/save",
                JSONObject().put("id", id).put("vpath", vpath).toString()),
        )
        return o.optString("name")
    }

    /**
     * 上传对话附件:init 走 /api/space/upload/init,分块与完成复用通用上传协议,
     * 完成后返回附件元数据(而不是普通上传的 vpath)。
     */
    fun spaceUpload(
        streamFactory: () -> InputStream,
        size: Long,
        name: String,
        mime: String,
        onProgress: (Long) -> Unit = {},
        control: UploadControl? = null,
    ): SpaceAttachment {
        val init = JSONObject(
            post("/api/space/upload/init",
                JSONObject().put("name", name).put("size", size).put("mime", mime).toString()),
        )
        val uploadId = init.getString("uploadId")
        control?.uploadId = uploadId
        var sent = init.getLong("received")
        val chunkSize = init.getLong("chunkSize").takeIf { it > 0 } ?: (16L * 1024 * 1024)
        val buffer = ByteArray(minOf(chunkSize, size).toInt().coerceAtLeast(1))

        streamFactory().use { input ->
            var skipped = 0L
            while (skipped < sent) {
                val n = input.skip(sent - skipped)
                if (n <= 0) break
                skipped += n
            }
            while (sent < size) {
                if (control != null && (control.paused || control.cancelled)) {
                    throw UploadInterrupted(control.cancelled)
                }
                val chunkLen = minOf(chunkSize, size - sent).toInt()
                var off = 0
                while (off < chunkLen) {
                    val n = input.read(buffer, off, chunkLen - off)
                    if (n <= 0) throw IOException("读取文件提前结束")
                    off += n
                }
                val body: RequestBody = buffer.toRequestBody("application/octet-stream".toMediaType(), 0, chunkLen)
                val req = Request.Builder()
                    .url(url("/api/upload/chunk", mapOf("id" to uploadId, "offset" to sent.toString())))
                    .post(body).build()
                http.newCall(req).execute().use { resp ->
                    val text = resp.body?.string() ?: ""
                    if (!resp.isSuccessful) throw ApiException(parseErr(text, resp.code))
                    sent = JSONObject(text).getLong("received")
                    onProgress(sent)
                }
            }
        }
        if (control != null && control.cancelled) throw UploadInterrupted(true)
        val done = JSONObject(
            post("/api/upload/complete", JSONObject().put("uploadId", uploadId).toString())
        )
        return done.optJSONObject("attachment")?.toSpaceAttachment()
            ?: throw ApiException("上传完成但未返回附件信息")
    }
}
