package com.linnas.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import coil.load
import coil.request.CachePolicy
import coil.request.ErrorResult
import coil.request.ImageRequest
import coil.request.SuccessResult
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.linnas.app.backup.BackupConfig
import com.linnas.app.transfer.TransferService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 保险箱:密码解锁后浏览/上传/播放/删除(AES 加密目录在服务端)。 */
class VaultActivity : AppCompatActivity() {

    private val client = LinNasClient()
    private var vt: String? = null
    private var vaultPath: String = ""   // 当前所在子目录(相对保险箱根,""=根)
    /** 最近一次 loadList 的条目,供图片查看器构建同目录图片集合(不必再请求一次)。 */
    private var lastEntries: List<VaultEntry> = emptyList()
    /** 本次进入页面是否用的是进程内会话 token(用于判断失败后要不要退回解锁)。 */
    private var resumedFromSession = false

    /** 静默解锁成功后要继续的动作(上传/导入等),见 withVaultToken。 */
    private var pendingTokenAction: ((String) -> Unit)? = null

    /**
     * 保险箱上传任务表(只在内存里)。
     *
     * 为什么不用 TransferStore 记上传:上传不走 TransferService(它只有下载能力),
     * 而且上传是瞬时任务,进程重启后本来就该消失。下载则复用 TransferStore
     * (kind=KIND_VAULT),这样能白拿进度、暂停/续传与失败重试。
     */
    private val records = VaultTransferRecords()

    /** 传输记录刷新定时器:上传进度是异步回调过来的,得自己定时重画。 */
    private val transferHandler = Handler(Looper.getMainLooper())
    private var transferTicker: Runnable? = null
    private lateinit var transferPanel: View
    private lateinit var transferBox: LinearLayout
    private lateinit var list: LinearLayout
    private lateinit var hint: TextView
    private lateinit var lockedPanel: View
    private lateinit var unlockedPanel: View
    private lateinit var emptyView: View

    private val pickFile = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        val token = vt ?: return@registerForActivityResult
        if (uris.isEmpty()) return@registerForActivityResult
        lifecycleScope.launch {
            for (uri in uris) {
                val name = queryName(uri) ?: "vault_${System.currentTimeMillis()}"
                val size = querySize(uri)
                // 先登记一条记录,上传过程中才有进度条可画
                val recId = "up_${System.currentTimeMillis()}_${name.hashCode()}"
                records.add(recId, name, size, VaultTransferDirection.UPLOAD, System.currentTimeMillis())
                startTransferTicker()
                try {
                    withContext(Dispatchers.IO) {
                        client.vaultUpload(
                            token, name, { contentResolver.openInputStream(uri)!! }, size, vaultPath,
                        ) { sent -> records.progress(recId, sent) }
                    }
                    records.finish(recId)
                    toast("已上传 $name")
                } catch (e: Exception) {
                    records.fail(recId, e.message ?: "未知错误")
                    toast("上传失败: ${e.message}")
                }
            }
            loadList()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        setContentView(R.layout.activity_vault)
        list = findViewById(R.id.vaultList)
        hint = findViewById(R.id.vaultHint)
        transferPanel = findViewById(R.id.vaultTransferPanel)
        transferBox = findViewById(R.id.vaultTransferBox)

        lockedPanel = findViewById(R.id.vaultLocked)
        unlockedPanel = findViewById(R.id.vaultUnlocked)
        emptyView = findViewById(R.id.vaultEmpty)

        findViewById<View>(R.id.btnVaultBack).setOnClickListener { finish() }
        findViewById<View>(R.id.btnVaultLock).setOnClickListener { lockNow() }
        findViewById<View>(R.id.btnVaultUnlock).setOnClickListener { promptUnlock() }
        // 上传 / 导入不再要求页面已解锁:有保存的密码就静默解锁,没有才弹密码框。
        findViewById<View>(R.id.btnVaultUpload).setOnClickListener {
            withVaultToken { pickFile.launch("*/*") }
        }
        findViewById<View>(R.id.btnVaultImport).setOnClickListener {
            withVaultToken { pickLibraryFile { vp -> importPath(vp) } }
        }
        findViewById<View>(R.id.btnVaultExport).setOnClickListener {
            toast("在文件右侧「⋯」菜单里选择「导出到…」")
        }
        findViewById<View>(R.id.btnVaultMkdir).setOnClickListener {
            if (vt == null) { toast("请先解锁"); return@setOnClickListener }
            showMkdir()
        }
        findViewById<View>(R.id.btnVaultPw).setOnClickListener {
            if (vt == null) { toast("请先解锁"); return@setOnClickListener }
            showChangePassword()
        }
        enter()
    }

    override fun onResume() {
        super.onResume()
        // 设置里已关闭生物识别时,顺手清掉已保存的保险箱密码——
        // 关掉开关后残留的凭据不该继续留在磁盘上;正常退出/返回不动它。
        if (!BiometricGate.isEnabled(this)) {
            BiometricGate.clearSecret(this, vaultPwKey())
        }
        // 回到页面时把保险箱里的传输记录刷一遍(下载可能是在后台完成的)
        if (vt != null) {
            renderTransfers()
            startTransferTicker()
        }
    }

    /** 页面销毁必须停掉定时器,否则 Handler 会一直持有 Activity(内存泄漏)。 */
    override fun onDestroy() {
        stopTransferTicker()
        super.onDestroy()
    }

    private fun showLocked() {
        lockedPanel.visibility = View.VISIBLE
        unlockedPanel.visibility = View.GONE
        hint.text = ""
        findViewById<View>(R.id.btnVaultMkdir).visibility = View.GONE
        findViewById<View>(R.id.btnVaultPw).visibility = View.GONE
    }

    private fun showUnlocked() {
        lockedPanel.visibility = View.GONE
        unlockedPanel.visibility = View.VISIBLE
        findViewById<View>(R.id.btnVaultMkdir).visibility = View.VISIBLE
        findViewById<View>(R.id.btnVaultPw).visibility = View.VISIBLE
    }

    // ---------- 传输记录(契约 §5.3) ----------

    /**
     * 启动传输记录的定时刷新器。
     *
     * 为什么需要定时器:上传进度由 LinNasClient.vaultUpload 的回调异步送来,
     * 下载进度写在 TransferStore 里由后台服务更新,两边都不会主动通知界面。
     */
    private fun startTransferTicker() {
        if (transferTicker != null) return
        val runnable = object : Runnable {
            override fun run() {
                if (isFinishing || isDestroyed) {
                    transferTicker = null
                    return
                }
                renderTransfers()
                // 没有进行中的任务就不必空转,但仍保留已完成的记录要能显示
                val downloadRunning = vaultTransfers().any {
                    it.state == TransferStore.ST_RUNNING || it.state == TransferStore.ST_QUEUED
                }
                if (!records.hasActive() && !downloadRunning) {
                    transferTicker = null
                    return
                }
                transferHandler.postDelayed(this, TRANSFER_TICK_MS)
            }
        }
        transferTicker = runnable
        transferHandler.post(runnable)
    }

    /** 停掉定时器(onDestroy 必须调用,否则泄漏 Activity)。 */
    private fun stopTransferTicker() {
        transferTicker?.let { transferHandler.removeCallbacks(it) }
        transferTicker = null
    }

    /** 保险箱里的下载任务(写在 TransferStore 里,kind=KIND_VAULT)。 */
    private fun vaultTransfers(): List<TransferStore.Item> = vaultTransferItems(TransferStore.all(this))

    /**
     * 画出保险箱的传输记录:上传来自内存表,下载来自 TransferStore。
     *
     * 为什么两类分开存:上传没有 URL、也不需要断点续传;下载要能暂停/续传,
     * 复用 TransferService 才有这些能力。
     */
    private fun renderTransfers() {
        if (!::transferBox.isInitialized) return
        val uploads = records.list()
        val downloads = vaultTransfers()
        if (uploads.isEmpty() && downloads.isEmpty()) {
            transferPanel.visibility = View.GONE
            transferBox.removeAllViews()
            return
        }
        transferPanel.visibility = View.VISIBLE
        transferBox.removeAllViews()
        for (rec in uploads) transferBox.addView(buildTransferRow(rec))
        for (d in downloads) transferBox.addView(buildTransferRow(d))
    }

    /** 一条传输记录卡片:名称 + 大小 + 进度条 + 状态。 */
    private fun buildTransferRow(rec: VaultTransferRecord): View {
        val v = layoutInflater.inflate(R.layout.item_vault_transfer, transferBox, false)
        v.findViewById<TextView>(R.id.tname).text = rec.name
        val sizeText = if (rec.size > 0) FileListAdapter.fmtSize(rec.size) else "大小未知"
        v.findViewById<TextView>(R.id.tstate).text = "${rec.stateText()} · $sizeText"
        val bar = v.findViewById<LinearProgressIndicator>(R.id.tprog)
        bar.max = 100
        val target = rec.percent
        // 完成后隐藏进度条:满格条会让人以为还在传
        bar.visibility = if (rec.state == VaultTransferState.DONE) View.GONE else View.VISIBLE
        if (v.tag != target) {
            v.tag = target
            bar.setProgressCompat(target, true)
        }
        return v
    }

    /** 一条下载记录卡片(数据在 TransferStore 里,格式与上传记录一致)。 */
    private fun buildTransferRow(item: TransferStore.Item): View {
        val v = layoutInflater.inflate(R.layout.item_vault_transfer, transferBox, false)
        v.findViewById<TextView>(R.id.tname).text = item.fileName.ifBlank { item.title }
        val pct = progressPercent(item.done, item.total)
        val stateText = when (item.state) {
            TransferStore.ST_DONE -> "已完成"
            TransferStore.ST_FAILED -> "失败:${item.error}"
            TransferStore.ST_CANCELLED -> "已取消"
            TransferStore.ST_PAUSED -> "已暂停 $pct%"
            TransferStore.ST_QUEUED -> "排队中"
            else -> "下载中 $pct%"
        }
        val sizeText = if (item.total > 0) FileListAdapter.fmtSize(item.total) else "大小未知"
        v.findViewById<TextView>(R.id.tstate).text = "$stateText · $sizeText"
        val bar = v.findViewById<LinearProgressIndicator>(R.id.tprog)
        bar.max = 100
        val target = if (item.state == TransferStore.ST_DONE) 100 else pct
        bar.visibility = if (item.state == TransferStore.ST_DONE) View.GONE else View.VISIBLE
        if (v.tag != target) {
            v.tag = target
            bar.setProgressCompat(target, true)
        }
        return v
    }

    // ---- v1.8.0 指纹快速解锁实现见文件末尾「生物识别快速解锁」小节 ----

    private fun enter() {
        lifecycleScope.launch {
            val st = try { withContext(Dispatchers.IO) { client.vaultStatus() } } catch (e: Exception) {
                toast("连接失败: ${e.message}"); finish(); return@launch
            }
            val exists = st.optBoolean("exists")
            if (!exists) { promptSetup(); return@launch }
            // 5 分钟免密窗口内直接恢复上次解锁,不再重复要密码:用户抱怨的正是
            //「退出保险箱再进又要输」——所以退出页面不加锁,只有超时/整机后台超时才锁。
            if (VaultSession.isUnlocked() && !VaultSession.token().isNullOrBlank()) {
                resumeFromSession()
            } else {
                promptUnlock()
            }
        }
    }

    /** 用进程内会话 token 直接进入已解锁状态(服务端 token 失效时 loadList 会退回解锁)。 */
    private fun resumeFromSession() {
        vt = VaultSession.token()
        resumedFromSession = true
        showUnlocked()
        loadList()
    }

    /**
     * 保险箱操作(导入 / 上传)不因「当前是否解锁」被挡住:
     * 已解锁直接用;有保存的密码就静默解锁;都没有才弹密码框,成功后继续原动作。
     */
    private fun withVaultToken(action: (String) -> Unit) {
        val cur = vt
        if (!cur.isNullOrBlank()) { action(cur); return }
        val saved = BiometricGate.loadSecret(this, vaultPwKey())
        if (saved.isNullOrBlank()) {
            pendingTokenAction = action
            promptUnlock()
            return
        }
        lifecycleScope.launch {
            val tok = try {
                withContext(Dispatchers.IO) { client.vaultUnlock(saved) }
            } catch (_: Exception) { "" }
            if (tok.isNotBlank()) {
                vt = tok
                VaultSession.unlock(this@VaultActivity, tok)
                showUnlocked()
                loadList()
                action(tok)
            } else {
                pendingTokenAction = action
                promptUnlock()
            }
        }
    }

    private fun promptSetup() {
        val sheet = Sheet(this, "创建保险箱", "设置一个至少 4 位的密码。忘记密码将无法恢复保险箱里的文件。")
        sheet.input("密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        sheet.input("再次输入密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        sheet.primary("创建") {
            val a = sheet.inputView(0)?.text?.toString().orEmpty()
            val b = sheet.inputView(1)?.text?.toString().orEmpty()
            if (a.length < 4 || a != b) {
                sheet.inputView(1)?.error = "两次密码不一致或太短"
                toast("两次密码不一致或太短")
                return@primary
            }
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.vaultSetup(a) }
                } catch (e: Exception) {
                    toast("创建失败: ${e.message}")
                    return@launch
                }
                // 创建成功后直接用刚设置的密码换 token 进入已解锁状态,
                // 不再「创建完又让用户输一次刚设置的密码」。
                sheet.dismiss()
                val tok = try { withContext(Dispatchers.IO) { client.vaultUnlock(a) } } catch (_: Exception) { "" }
                if (tok.isNotBlank()) {
                    vt = tok
                    VaultSession.unlock(this@VaultActivity, tok)
                    hint.text = "已解锁 · 文件在服务端加密存储"
                    showUnlocked()
                    loadList()
                    toast("保险箱已创建")
                } else {
                    // 极端情况(换 token 网络失败):保险箱已创建,退回手动解锁流程。
                    toast("保险箱已创建,请解锁")
                    promptUnlock()
                }
            }
        }
        sheet.tonal("取消") { sheet.dismiss(); finish() }
        sheet.show()
    }

    /** 解锁入口:设置里开着生物识别就优先自动弹指纹;首次还没有已保存密码时自动回退到密码输入。 */
    private fun promptUnlock() {
        showLocked()
        if (bioAvailable()) {
            bioUnlockThenFallBack()
        } else {
            showPasswordSheet()
        }
    }

    /** 生物识别既要在设置里开启,也要设备真能用;两者缺一都走密码。 */
    private fun bioAvailable(): Boolean =
        BiometricGate.isEnabled(this) && BiometricGate.canUse(this)

    /** 指纹解锁的前提:开关开启 + 设备可用 + 已自动保存过密码。 */
    private fun bioUnlockAvailable(): Boolean =
        bioAvailable() && !BiometricGate.loadSecret(this, vaultPwKey()).isNullOrBlank()

    /** 密码解锁 Sheet:生物识别可用时额外给一行「用指纹解锁」,方便取消/失败后重试。 */
    private fun showPasswordSheet() {
        val sheet = Sheet(this, "解锁保险箱", "输入保险箱密码后,文件在手机上即可浏览与播放。")
        if (bioUnlockAvailable()) {
            sheet.row(R.drawable.ic_login_fingerprint, "用指纹解锁", "验证已保存的指纹,免输入密码") {
                bioUnlockThenFallBack()
            }
        }
        sheet.input("保险箱密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        sheet.primary("解锁") {
            val pwText = sheet.inputView(0)?.text?.toString().orEmpty()
            unlockWithPassword(pwText, viaBio = false, sheet = sheet) { msg ->
                sheet.inputView(0)?.error = msg
                toast(msg)
            }
        }
        sheet.tonal("取消") { sheet.dismiss(); finish() }
        sheet.show()
    }

    /** 用密码换 token 并进入已解锁状态;成功后记录 5 分钟免密窗口。 */
    private fun unlockWithPassword(
        pw: String,
        viaBio: Boolean,
        sheet: Sheet? = null,
        onError: (String) -> Unit,
    ) {
        lifecycleScope.launch {
            try {
                val tok = withContext(Dispatchers.IO) { client.vaultUnlock(pw) }
                if (tok.isBlank()) { onError("密码错误"); return@launch }
                vt = tok
                // 只要设置里开着生物识别就自动保存密码,下次进保险箱直接弹指纹,
                // 用户不必再勾选任何开关;保存失败只影响指纹入口,不影响本次解锁。
                if (bioAvailable() &&
                    !BiometricGate.saveSecret(this@VaultActivity, vaultPwKey(), pw)
                ) {
                    Log.w(TAG, "自动保存指纹解锁密码失败,下次进入仍需输入密码")
                }
                VaultSession.unlock(this@VaultActivity, tok)
                // 解锁成功后自动关闭密码输入弹层,避免停留在已解锁页面上。
                sheet?.dismiss()
                hint.text = if (viaBio) "已通过生物识别解锁 · 文件在服务端加密存储" else "已解锁 · 文件在服务端加密存储"
                showUnlocked()
                loadList()
                // 若是静默解锁失败后回退到密码框的,解锁成功后继续原动作(上传/导入)。
                pendingTokenAction?.let { act -> pendingTokenAction = null; act(tok) }
            } catch (e: Exception) {
                onError(if (viaBio) "指纹解锁失败: ${e.message}" else "解锁失败: ${e.message}")
            }
        }
    }

    /**
     * 指纹验证成功后用已保存的密码解锁;验证框被关掉(取消/超时/锁定)才回退到密码 Sheet。
     * 单次识别失败不会关闭系统弹窗,用户可在弹窗内重试,此时不弹密码 Sheet 打断。
     */
    private fun bioUnlockThenFallBack() {
        val saved = BiometricGate.loadSecret(this, vaultPwKey())
        if (saved.isNullOrBlank()) { showPasswordSheet(); return }
        BiometricGate.authenticate(
            this, "指纹/面容解锁", "验证后解锁保险箱",
            onSuccess = {
                unlockWithPassword(saved, viaBio = true) { msg -> toast(msg) }
            },
            onFail = { msg ->
                if (msg == BiometricGate.MSG_RETRY) toast(msg) else showPasswordSheet()
            },
        )
    }

    private fun lockNow() {
        val token = vt ?: return
        lifecycleScope.launch {
            try { withContext(Dispatchers.IO) { client.vaultLock(token) } } catch (_: Exception) { }
            vt = null
            vaultPath = ""
            VaultSession.lock()
            list.removeAllViews()
            emptyView.visibility = View.GONE
            // 手动锁定只清会话,不清已保存的指纹密码:重进保险箱仍可自动弹指纹。
            // 真正要清理的是「改密码」和「设置里关闭生物识别」两条路径。
            showLocked()
            promptUnlock()
        }
    }

    private fun loadList() {
        val token = vt ?: return
        lifecycleScope.launch {
            val entries = try {
                withContext(Dispatchers.IO) { client.vaultList(token, vaultPath) }
            } catch (e: Exception) {
                // 从免密会话恢复后首次拉取失败:多半是服务端已失效(改密码/重启),
                // 清掉会话退回解锁,而不是停在空列表反复报错。
                if (resumedFromSession) {
                    resumedFromSession = false
                    vt = null
                    VaultSession.lock()
                    toast("保险箱会话已失效,请重新解锁")
                    promptUnlock()
                } else {
                    toast("读取失败: ${e.message}")
                }
                return@launch
            }
            resumedFromSession = false
            lastEntries = entries
            list.removeAllViews()
            // 面包屑/当前位置
            hint.text = if (vaultPath.isBlank()) "保险箱根目录 · 服务端加密存储" else "位置: /$vaultPath"
            // 返回上级
            if (vaultPath.isNotBlank()) {
                val up = layoutInflater.inflate(R.layout.item_file, list, false)
                up.findViewById<ImageView>(R.id.ficon).setImageResource(R.drawable.ic_folder)
                up.findViewById<ImageView>(R.id.ficon).imageTintList = ThemeColors.csl(this@VaultActivity, R.attr.lTextDim)
                up.findViewById<TextView>(R.id.fname).text = ".. 返回上级"
                up.findViewById<TextView>(R.id.fmeta).text = ""
                up.findViewById<View>(R.id.fmore).visibility = View.GONE
                up.setOnClickListener {
                    vaultPath = if (vaultPath.contains('/')) vaultPath.substringBeforeLast('/') else ""
                    loadList()
                }
                list.addView(up)
            }
            emptyView.visibility = if (entries.isEmpty() && vaultPath.isBlank()) View.VISIBLE else View.GONE
            if (entries.isEmpty() && vaultPath.isBlank()) { hint.text = "保险箱是空的"; return@launch }
            for (e in entries) {
                val rel = e.path.ifBlank { vaultJoin(vaultPath, e.name) }
                val ext = e.name.substringAfterLast('.', "").lowercase()
                val row = layoutInflater.inflate(R.layout.item_file, list, false)
                val icon = row.findViewById<ImageView>(R.id.ficon)
                val thumb = row.findViewById<ImageView>(R.id.fthumb)
                val iconRes = when {
                    e.isDir -> R.drawable.ic_folder
                    ext in FileListAdapter.VIDEO -> R.drawable.ic_video
                    ext in FileListAdapter.IMAGE -> R.drawable.ic_image
                    ext in FileListAdapter.AUDIO -> R.drawable.ic_music
                    else -> R.drawable.ic_file
                }
                icon.setImageResource(iconRes)
                icon.imageTintList = ThemeColors.csl(this@VaultActivity, R.attr.lPrimary)
                // 图片/视频显示解密后的缩略图(服务端 /api/vault/thumb,仅内存缓存、不落明文);
                // 生成失败(如视频无关键帧)则回退到类型图标。
                if (!e.isDir && (ext in FileListAdapter.IMAGE || ext in FileListAdapter.VIDEO)) {
                    // 先乐观显示缩略图占位(图标隐藏),加载成功即显示;失败再回退图标。
                    icon.visibility = View.GONE
                    thumb.visibility = View.VISIBLE
                    thumb.load(client.vaultThumbUrl(token, rel)) {
                        crossfade(true)
                        // 保险箱缩略图是解密后的明文:显式禁用磁盘缓存,只在内存使用。
                        diskCachePolicy(CachePolicy.DISABLED)
                        memoryCachePolicy(CachePolicy.ENABLED)
                        listener(object : ImageRequest.Listener {
                            override fun onSuccess(request: ImageRequest, result: SuccessResult) {
                                icon.visibility = View.GONE
                                thumb.visibility = View.VISIBLE
                            }

                            override fun onError(request: ImageRequest, result: ErrorResult) {
                                Log.w(TAG, "保险箱缩略图加载失败 path=$rel: ${result.throwable.message}")
                                thumb.visibility = View.GONE
                                icon.visibility = View.VISIBLE
                            }
                        })
                    }
                }
                row.findViewById<TextView>(R.id.fname).text = e.name
                row.findViewById<TextView>(R.id.fmeta).text =
                    if (e.isDir) ""
                    else FileListAdapter.fmtSize(e.size) + if (e.modTime > 0) "  ·  " + FileListAdapter.fmtDate(e.modTime) else ""
                row.findViewById<View>(R.id.fmore).setOnClickListener { _ ->
                    // 用底部 Sheet 替代系统弹出菜单,统一操作菜单观感
                    val sheet = Sheet(this@VaultActivity, e.name)
                    if (!e.isDir) {
                        sheet.row(R.drawable.ic_download, "下载到手机") {
                            sheet.dismiss()
                            // 走 TransferService(而不是系统 DownloadManager):
                            // 这样才有进度条、暂停/续传与失败重试,并能在保险箱页显示传输记录。
                            // kind=KIND_VAULT 让普通「传输」页把它过滤掉 —— 保险箱文件名属于隐私。
                            val item = TransferStore.Item(
                                id = java.util.UUID.randomUUID().toString(),
                                title = e.name,
                                url = client.vaultRawUrl(token, rel, download = true),
                                fileName = e.name,
                                kind = TransferStore.KIND_VAULT,
                                total = e.size,
                            )
                            TransferService.enqueue(this@VaultActivity, item)
                            startTransferTicker()
                            toast("开始下载 ${e.name}")
                        }
                        sheet.row(R.drawable.ic_upload, "导出到存储库…") { exportEntry(e, rel) }
                    }
                    sheet.row(R.drawable.ic_trash_bin, "删除", destructive = true) { confirmDelete(e, rel) }
                    sheet.show()
                }
                row.setOnClickListener {
                    if (e.isDir) { vaultPath = rel; loadList() } else openEntry(e, rel)
                }
                list.addView(row)
            }
        }
    }

    private fun vaultJoin(dir: String, name: String) =
        if (dir.isBlank()) name else dir.trimEnd('/') + "/" + name

    /** 在保险箱内新建文件夹(当前目录下)。 */
    private fun showMkdir() {
        val token = vt ?: return
        val sheet = Sheet(this, "新建文件夹")
        sheet.input("文件夹名称")
        sheet.primary("创建") {
            val nm = sheet.value(0)
            if (nm.isBlank()) {
                sheet.inputView(0)?.error = "请输入名称"
                toast("请输入名称")
                return@primary
            }
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.vaultMkdir(token, vaultJoin(vaultPath, nm)) }
                    sheet.dismiss()
                    toast("已创建 $nm")
                    loadList()
                } catch (e: Exception) { toast("创建失败: ${e.message}") }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    /** 修改保险箱密码(成功后所有保险箱会话失效,需重新解锁)。 */
    private fun showChangePassword() {
        val sheet = Sheet(this, "修改保险箱密码")
        sheet.input("当前密码", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        sheet.input("新密码(至少 4 位)", inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD)
        sheet.primary("修改") {
            val old = sheet.inputView(0)?.text?.toString().orEmpty()
            val nw = sheet.inputView(1)?.text?.toString().orEmpty()
            if (old.isBlank() || nw.length < 4) {
                sheet.inputView(1)?.error = "请填写当前密码,新密码至少 4 位"
                toast("请填写当前密码,新密码至少 4 位")
                return@primary
            }
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.vaultChangePassword(old, nw) }
                    toast("密码已修改,请重新解锁")
                    vt = null
                    vaultPath = ""
                    VaultSession.lock()
                    list.removeAllViews()
                    emptyView.visibility = View.GONE
                    // 旧密码已作废,清掉之前自动保存的指纹密码;下次解锁成功会重新自动保存。
                    BiometricGate.clearSecret(this@VaultActivity, vaultPwKey())
                    sheet.dismiss()
                    showLocked()
                    promptUnlock()
                } catch (e: Exception) { toast("修改失败: ${e.message}") }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    private fun openEntry(e: VaultEntry, rel: String) {
        val token = vt ?: return
        val ext = e.name.substringAfterLast('.', "").lowercase()
        when {
            // 点图片直接查看(应用内浏览器),不再落到下载。
            ext in FileListAdapter.IMAGE -> openVaultGallery(rel)
            // 视频/音频用播放器边解密边播放(支持拖动)。
            ext in FileListAdapter.VIDEO || ext in FileListAdapter.AUDIO -> {
                startActivity(Intent(this, PlayerActivity::class.java).apply {
                    putExtra(PlayerActivity.EXTRA_URL, client.vaultRawUrl(token, rel))
                    putExtra(PlayerActivity.EXTRA_TITLE, e.name)
                })
            }
            // 其余类型没有内置查看器:不自动下载(下载走「⋯」菜单,由用户自己决定),仅提示。
            else -> toast("该类型暂不支持预览，可在「⋯」菜单中下载")
        }
    }

    /** 保险箱图片查看:把当前目录内的图片交给应用内浏览器(URL 已含 vt,无需额外鉴权头)。 */
    private fun openVaultGallery(currentRel: String) {
        val token = vt ?: return
        val imgs = lastEntries.filter {
            !it.isDir && it.name.substringAfterLast('.', "").lowercase() in FileListAdapter.IMAGE
        }
        if (imgs.isEmpty()) { toast("没有可浏览的图片"); return }
        val vpaths = ArrayList<String>()
        val names = ArrayList<String>()
        val urls = ArrayList<String>()
        for (it in imgs) {
            val rel = it.path.ifBlank { vaultJoin(vaultPath, it.name) }
            vpaths.add(rel)
            names.add(it.name)
            urls.add(client.vaultRawUrl(token, rel))
        }
        ImageActivity.start(this, vpaths, names, urls, vpaths.indexOf(currentRel).coerceAtLeast(0))
    }

    private fun confirmDelete(e: VaultEntry, rel: String) {
        val token = vt ?: return
        val sheet = Sheet(this, "删除", "从保险箱删除「${e.name}」?保险箱内容直接永久删除,不会进入回收站。")
        sheet.danger("删除") {
            sheet.dismiss()
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.vaultDelete(token, listOf(rel)) }
                    loadList()
                } catch (ex: Exception) { toast("失败: ${ex.message}") }
            }
        }
        sheet.tonal("取消") { sheet.dismiss() }
        sheet.show()
    }

    // ---------- 导入 / 导出 ----------

    private fun importPath(vpath: String) {
        val token = vt ?: return
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.vaultImport(token, listOf(vpath), vaultPath) }
                toast("已移入保险箱:$vpath")
                loadList()
            } catch (e: Exception) { toast("导入失败: ${e.message}") }
        }
    }

    private fun exportEntry(e: VaultEntry, rel: String) {
        pickLibraryDir { dest ->
            val token = vt ?: return@pickLibraryDir
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.vaultExport(token, listOf(rel), dest) }
                    toast("已导出到 $dest")
                    loadList()
                } catch (ex: Exception) { toast("导出失败: ${ex.message}") }
            }
        }
    }

    /** 存储库文件选择:库 → 目录 → 文件(单选)。 */
    private fun pickLibraryFile(onPick: (String) -> Unit) = pickLibrary(selectDirs = false, onDir = null, onFile = onPick)

    /** 存储库目录选择:库 → 目录。 */
    private fun pickLibraryDir(onPick: (String) -> Unit) = pickLibrary(selectDirs = true, onDir = onPick, onFile = null)

    private fun pickLibrary(selectDirs: Boolean, onDir: ((String) -> Unit)?, onFile: ((String) -> Unit)?) {
        // 目录浏览需要原地刷新 + 自定义内容,用 Sheet 的持久容器承载
        val sheet = Sheet(this, if (selectDirs) "选择导出目录" else "选择要导入的文件")
        val area = sheet.customArea()
        val crumb = TextView(this).apply { setTextColor(ThemeColors.textDim(this@VaultActivity)); textSize = 12f }
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = android.widget.ScrollView(this).apply { addView(box) }
        area.addView(crumb)
        area.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(340)))

        // 目录选择用「选这里」;文件选择用「关闭」(点文件本身即选中并关闭)
        if (selectDirs) {
            sheet.primary("选这里") {
                if (currentPath.isNotEmpty()) { sheet.dismiss(); onDir?.invoke(currentPath) }
                else toast("先进入一个目录")
            }
        } else {
            sheet.primary("关闭") { sheet.dismiss() }
        }
        sheet.tonal("取消") { sheet.dismiss() }

        fun row(label: String, isDir: Boolean, onClick: () -> Unit) {
            val item = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = android.view.Gravity.CENTER_VERTICAL
                minimumHeight = (52 * resources.displayMetrics.density).toInt()
                setPadding(4, 6, 4, 6)
                isClickable = true
                isFocusable = true
                val ta = theme.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground))
                background = ta.getDrawable(0)
                ta.recycle()
                setOnClickListener { onClick() }
            }
            val ic = ImageView(this).apply {
                setImageResource(if (isDir) R.drawable.ic_folder else R.drawable.ic_file)
                imageTintList = ThemeColors.csl(this@VaultActivity, if (isDir) R.attr.lPrimary else R.attr.lTextDim)
            }
            item.addView(ic, LinearLayout.LayoutParams((20 * resources.displayMetrics.density).toInt(), (20 * resources.displayMetrics.density).toInt()))
            val tv = TextView(this).apply {
                text = label
                setTextColor(ThemeColors.text(this@VaultActivity))
                textSize = 14f
                maxLines = 1
                ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
                setPadding((12 * resources.displayMetrics.density).toInt(), 0, 0, 0)
            }
            item.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            box.addView(item, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        }
        fun load(vp: String) {
            currentPath = vp
            crumb.text = "位置: " + vp.ifEmpty { "存储库" }
            box.removeAllViews()
            if (vp.isEmpty()) {
                lifecycleScope.launch {
                    val libs = try { withContext(Dispatchers.IO) { client.libs() } } catch (_: Exception) { emptyList() }
                    libs.forEach { l -> row(l.name, true) { load("/" + l.id) } }
                }
                return
            }
            row(".. 返回上级", true) { load(if (vp.count { it == '/' } <= 1) "" else vp.substringBeforeLast('/')) }
            lifecycleScope.launch {
                val resp = try { withContext(Dispatchers.IO) { client.ls(vp) } } catch (_: Exception) { null }
                resp?.entries?.forEach { e ->
                    val child = vp.trimEnd('/') + "/" + e.name
                    if (e.isDir) row(e.name, true) { load(child) }
                    else if (!selectDirs) row(e.name, false) { sheet.dismiss(); onFile?.invoke(child) }
                }
            }
        }
        load("")
        sheet.show()
    }

    private var currentPath: String = ""

    private fun queryName(uri: Uri): String? = contentResolver.query(uri, null, null, null, null)?.use { c ->
        val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        if (i >= 0 && c.moveToFirst()) c.getString(i) else null
    }

    private fun querySize(uri: Uri): Long = contentResolver.query(uri, null, null, null, null)?.use { c ->
        val i = c.getColumnIndex(OpenableColumns.SIZE)
        if (i >= 0 && c.moveToFirst()) c.getLong(i) else 0L
    } ?: 0L

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun toast(msg: String) = android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).show()

    // ---------- 生物识别快速解锁 ----------

    // 不再有勾选开关与单独的「指纹解锁」按钮:设置里开着生物识别时,
    // 进保险箱(promptUnlock)自动弹指纹;密码解锁成功会自动保存密码,
    // 取消/失败时由密码输入框里的「用指纹解锁」一行作为重试入口。

    // 说明:退出页面时不再清已保存的保险箱密码、也不锁 VaultSession——
    // 用户诉求是「退出保险箱再进不要重输」。真正的重新验证由以下路径保证:
    // 手动「锁定」(lockNow)、修改密码、或 App 真正退到后台/进程结束后超时。

    companion object {
        private const val TAG = "VaultActivity"
        private const val KEY_VAULT_PW = "bio_vault_pw"

        /** 传输记录刷新周期(ms):进度是异步回调来的,400ms 足够跟手又不浪费。 */
        private const val TRANSFER_TICK_MS = 400L
    }

    /**
     * 指纹解锁用的保险箱密码按「服务器地址」分开存。
     *
     * 之前只有一个全局键：连过另一台服务端并解锁后，同一串密文被另一台服务的密码覆盖，
     * 换回原服务器时指纹解锁必然失败。分键存储后，每台服务端各自记住自己的密码；
     * 新服务器首次进入时没有对应密文 → 自然回退到密码输入，输入一次后才会启用指纹。
     */
    private fun vaultPwKey(): String = "$KEY_VAULT_PW|${ServerConfig.baseUrl.trimEnd('/')}"
}

/**
 * 进程内保险箱解锁会话:让「退出保险箱页面」不丢失解锁状态。
 *
 * 服务端会话现在有效期 24 小时且带滑动续期(每次访问都顺延),所以客户端
 * 不再自己设 5 分钟超时——否则明明服务端还认,客户端却逼用户重新输密码。
 * token 只放在内存里:进程被杀即失效,避免把解锁凭据长期留在磁盘上。
 */
object VaultSession {
    private var token: String? = null    // 服务端保险箱 token,退出页面时保留

    fun isUnlocked(): Boolean = !token.isNullOrBlank()

    /** 记录 token;上下文参数预留给以后做跨进程持久化,当前只用内存。 */
    fun unlock(ctx: Context, tok: String? = null) {
        token = tok ?: token
    }

    fun token(): String? = token

    /** 立即失效(手动锁定、改密码、升级、会话被服务端拒绝时调用)。 */
    fun lock() {
        token = null
    }

    /** 兼容旧调用:App 退到后台不再自动上锁(服务端 24h 滑动会话足够)。 */
    fun onAppBackground() {}
    /** 兼容旧调用:App 回前台不再自动上锁。 */
    fun onAppForeground() {}
}
