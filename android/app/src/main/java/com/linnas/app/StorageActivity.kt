package com.linnas.app

import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * 存储分析(只读):占用概览 / 大文件 Top / 重复文件扫描状态与结果 /
 * 校验巡检状态与历史 / 自动整理规则与作业(仅管理员可见)。
 *
 * 这里只做查看与「触发只读扫描」;删除、执行整理等破坏性操作仍走 Web 管理端。
 */
class StorageActivity : ScreenScaffold() {

    private var dupScanning = false

    private val canOrganize: Boolean
        get() = SettingsState.canAdmin(ServerConfig.multiUser, ServerConfig.sessionRole)

    override fun title() = "存储分析"

    override fun onCreateScreen() {
        addHeaderAction("刷新") { load() }
        load()
    }

    private fun load() {
        clearContent()
        addLoading()
        lifecycleScope.launch {
            val summary = fetch { client.storageSummary() }
            val disks = fetch { client.disksHealth() }
            val large = fetch { client.storageLarge(20, 100) }
            val dup = fetch { client.duplicateStatus() }
            val patrol = fetch { client.patrolStatus() }
            val history = fetch { client.patrolLast(10) }
            val rules = if (canOrganize) fetch { client.organizeRules() } else null
            val jobs = if (canOrganize) fetch { client.organizeJobs() } else null

            clearContent()
            renderSummary(summary)
            renderDisks(disks)
            renderLarge(large)
            renderDup(dup)
            renderPatrol(patrol, history)
            if (canOrganize) renderOrganize(rules, jobs)
        }
    }

    /** 单个接口失败不影响整页:返回 null 由各分区显示「读取失败」。 */
    private suspend fun fetch(block: suspend () -> JSONObject): JSONObject? =
        withContext(Dispatchers.IO) {
            try {
                block()
            } catch (_: Exception) {
                null
            }
        }

    private fun renderSummary(summary: JSONObject?) {
        addSectionHeader("概览")
        addCard { card ->
            card.addView(ScreenUi.cardHeader(this, R.drawable.ic_cloud, "存储占用", "按存储库汇总"))
            if (summary == null) {
                card.addView(ScreenUi.note(this, "索引未启用或读取失败"))
                return@addCard
            }
            addKeyValue(card, "文件总数", summary.optLong("totalFiles").toString())
            addKeyValue(card, "占用空间", FileListAdapter.fmtSize(summary.optLong("totalBytes")))
            val libs = summary.optJSONArray("libs") ?: JSONArray()
            for (i in 0 until libs.length()) {
                val lib = libs.optJSONObject(i) ?: continue
                addKeyValue(
                    card,
                    lib.optString("name").ifBlank { lib.optString("id") },
                    "${FileListAdapter.fmtSize(lib.optLong("bytes"))} · ${lib.optLong("files")} 个文件",
                )
            }
        }
    }

    private fun renderDisks(resp: JSONObject?) {
        addSectionHeader("磁盘健康")
        addCard { card ->
            card.addView(
                ScreenUi.cardHeader(
                    this,
                    R.drawable.ic_devices,
                    "物理磁盘",
                    "型号 / 介质 / 健康状态(服务端缓存 5 分钟)",
                ),
            )
            if (resp == null) {
                card.addView(ScreenUi.note(this, "读取失败或权限不足"))
                return@addCard
            }
            if (!resp.optBoolean("supported")) {
                card.addView(ScreenUi.note(this, resp.optString("reason").ifBlank { "当前平台不支持读取物理磁盘健康" }))
                return@addCard
            }
            val note = resp.optString("note")
            if (note.isNotBlank()) card.addView(ScreenUi.note(this, note))
            val disks = resp.optJSONArray("disks") ?: JSONArray()
            if (disks.length() == 0) {
                card.addView(ScreenUi.note(this, "未读取到物理磁盘信息"))
                return@addCard
            }
            for (i in 0 until disks.length()) {
                val d = disks.optJSONObject(i) ?: continue
                val health = d.optString("healthStatus").ifBlank { "Unknown" }
                val title = d.optString("drive").ifBlank { "-" } + " · " + d.optString("model").ifBlank { "未知型号" }
                val total = d.optLong("totalGB")
                val used = total - d.optLong("freeGB")
                val use = if (total > 0) " · 已用 $used/$total GB" else ""
                addKeyValue(
                    card,
                    title,
                    d.optString("mediaType").ifBlank { "未知介质" } + " · " + health + use,
                )
            }
        }
    }

    private fun renderLarge(large: JSONObject?) {
        addSectionHeader("大文件")
        val items = large?.optJSONArray("items") ?: JSONArray()
        val total = large?.optInt("total") ?: 0
        val totalSize = large?.optLong("totalSize") ?: 0
        addCard { card ->
            card.addView(
                ScreenUi.cardHeader(
                    this,
                    R.drawable.ic_file,
                    "大文件 Top ${items.length()}",
                    if (total > 0) "≥ 100 MB · 共 $total 个 · 合计 ${FileListAdapter.fmtSize(totalSize)}" else "≥ 100 MB",
                ),
            )
            if (items.length() == 0) {
                card.addView(ScreenUi.note(this, "没有超过 100 MB 的文件"))
                return@addCard
            }
            for (i in 0 until items.length()) {
                val f = items.optJSONObject(i) ?: continue
                val row = ScreenUi.keyValue(
                    this,
                    f.optString("name").ifBlank { f.optString("path") },
                    FileListAdapter.fmtSize(f.optLong("size")),
                )
                row.isClickable = true
                row.foreground = getDrawable(R.drawable.bg_ripple)
                row.setOnClickListener { showPath(f) }
                card.addView(row)
            }
        }
    }

    private fun showPath(f: JSONObject) {
        val sheet = Sheet(this, f.optString("name").ifBlank { "文件详情" })
        sheet.keyValue("路径", f.optString("path"), mono = true)
        sheet.keyValue("大小", FileListAdapter.fmtSize(f.optLong("size")))
        sheet.keyValue("修改时间", formatTs(f.optLong("modTime")))
        sheet.keyValue("类型", f.optString("kind").ifBlank { "-" })
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    private fun renderDup(dup: JSONObject?) {
        addSectionHeader("重复文件")
        val scanning = dup?.optBoolean("scanning") ?: false
        dupScanning = scanning
        val progress = dup?.optJSONObject("progress")
        val done = progress?.optInt("done") ?: 0
        val total = progress?.optInt("total") ?: 0
        val groups = dup?.optJSONArray("groups") ?: JSONArray()
        val wasted = dup?.optLong("wastedBytes") ?: 0
        val scannedAt = dup?.optLong("scannedAt") ?: 0

        addCard { card ->
            card.addView(
                ScreenUi.cardHeader(
                    this,
                    R.drawable.ic_scan,
                    "重复文件扫描",
                    when {
                        dup == null -> "索引未启用或读取失败"
                        scanning -> "扫描中 $done / $total"
                        scannedAt > 0 -> "上次扫描 " + formatTs(scannedAt)
                        else -> "尚未扫描"
                    },
                ),
            )
            if (dup != null) {
                addKeyValue(card, "重复组", groups.length().toString())
                addKeyValue(card, "可释放空间", FileListAdapter.fmtSize(wasted))
                val minSize = dup.optLong("minSize")
                if (minSize > 0) addKeyValue(card, "最小文件", FileListAdapter.fmtSize(minSize))
            }
            card.addView(
                ScreenUi.tonalButton(this, if (scanning) "扫描中…" else "开始扫描") {
                    if (!dupScanning) startDupScan()
                }.apply {
                    layoutParams = android.widget.LinearLayout.LayoutParams(
                        android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                        dp(44),
                    ).apply { topMargin = dp(12) }
                },
            )
            if (groups.length() > 0) {
                card.addView(
                    ScreenUi.tonalButton(this, "查看重复组") { showDupGroups(groups) }.apply {
                        layoutParams = android.widget.LinearLayout.LayoutParams(
                            android.widget.LinearLayout.LayoutParams.MATCH_PARENT,
                            dp(44),
                        ).apply { topMargin = dp(8) }
                    },
                )
            }
        }
    }

    private fun startDupScan() {
        if (dupScanning) {
            toast("扫描进行中,请稍候")
            return
        }
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.duplicateScan(1) }
                toast("已开始扫描")
                // 轮询到扫描结束(最多约 2 分钟),期间保持页面可操作。
                repeat(60) {
                    delay(2000)
                    val st = fetch { client.duplicateStatus() } ?: return@repeat
                    if (!st.optBoolean("scanning")) {
                        toast("扫描完成")
                        load()
                        return@launch
                    }
                    if (it % 5 == 0) load()
                }
            } catch (e: Exception) {
                toast("启动失败: ${e.message}")
            }
        }
    }

    private fun showDupGroups(groups: JSONArray) {
        val sheet = Sheet(this, "重复文件组", "共 ${groups.length()} 组,可按需在 Web 管理端清理")
        val limit = minOf(groups.length(), 30)
        for (i in 0 until limit) {
            val g = groups.optJSONObject(i) ?: continue
            val files = g.optJSONArray("files") ?: JSONArray()
            val names = (0 until minOf(files.length(), 3)).mapNotNull {
                files.optJSONObject(it)?.optString("name")
            }
            sheet.row(
                0,
                "${files.length()} 个副本 · ${FileListAdapter.fmtSize(g.optLong("size"))}",
                subtitle = names.joinToString("、"),
            )
        }
        if (groups.length() > limit) sheet.text("仅显示前 $limit 组,请到 Web 管理端查看全部")
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    private fun renderPatrol(patrol: JSONObject?, history: JSONObject?) {
        addSectionHeader("校验巡检")
        addCard { card ->
            card.addView(ScreenUi.cardHeader(this, R.drawable.ic_wrench, "巡检状态", "只报告文件变化 / 缺失,不修改任何文件"))
            if (patrol == null) {
                card.addView(ScreenUi.note(this, "巡检未启用或读取失败"))
            } else {
                val running = patrol.optBoolean("running")
                val done = patrol.optInt("done")
                val total = patrol.optInt("total")
                addKeyValue(card, "状态", if (running) "巡检中 $done / $total" else "空闲")
                if (running && patrol.optString("current").isNotBlank()) {
                    addKeyValue(card, "当前", patrol.optString("current"))
                }
                addKeyValue(card, "基线文件", patrol.optInt("baseline").toString())
                addKeyValue(card, "内容变化", (patrol.optJSONArray("changed")?.length() ?: 0).toString())
                addKeyValue(card, "文件缺失", (patrol.optJSONArray("missing")?.length() ?: 0).toString())
                addKeyValue(card, "读取失败", (patrol.optJSONArray("failed")?.length() ?: 0).toString())
                val lastError = patrol.optString("lastError")
                if (lastError.isNotBlank()) card.addView(ScreenUi.note(this, "最近错误:$lastError"))
            }

            val items = history?.optJSONArray("items") ?: JSONArray()
            if (items.length() > 0) {
                card.addView(ScreenUi.note(this, "最近巡检"))
                for (i in 0 until items.length()) {
                    val h = items.optJSONObject(i) ?: continue
                    val mode = if (h.optString("mode") == "deep") "深度" else "快速"
                    addKeyValue(
                        card,
                        "$mode · ${formatTs(h.optLong("finishedAt"))}",
                        "检查 ${h.optInt("total")} · 变化 ${h.optInt("changed")} · 缺失 ${h.optInt("missing")} · ${h.optLong("durationSec")}s",
                    )
                }
            }
        }
    }

    private fun renderOrganize(rules: JSONObject?, jobs: JSONObject?) {
        addSectionHeader("自动整理")
        addCard { card ->
            card.addView(ScreenUi.cardHeader(this, R.drawable.ic_folder, "整理规则", "只读查看;新建与执行请用 Web 管理端"))
            val arr = rules?.optJSONArray("rules") ?: JSONArray()
            if (arr.length() == 0) {
                card.addView(ScreenUi.note(this, "暂无整理规则"))
            } else {
                for (i in 0 until arr.length()) {
                    val r = arr.optJSONObject(i) ?: continue
                    val action = r.optJSONObject("action")
                    val target = action?.optString("moveTo").orEmpty()
                    addKeyValue(
                        card,
                        r.optString("name").ifBlank { r.optString("id") },
                        (if (r.optBoolean("enabled")) "启用" else "停用") +
                            (if (target.isNotBlank()) " · → $target" else ""),
                    )
                }
            }
        }
        addCard { card ->
            card.addView(ScreenUi.cardHeader(this, R.drawable.ic_history, "最近作业", "整理 / 撤销记录"))
            val arr = jobs?.optJSONArray("items") ?: JSONArray()
            if (arr.length() == 0) {
                card.addView(ScreenUi.note(this, "暂无作业记录"))
                return@addCard
            }
            val limit = minOf(arr.length(), 10)
            for (i in 0 until limit) {
                val j = arr.optJSONObject(i) ?: continue
                val kind = if (j.optString("kind") == "undo") "撤销" else "整理"
                addKeyValue(
                    card,
                    "$kind · ${j.optString("ruleName").ifBlank { j.optString("ruleId") }}",
                    "移动 ${j.optInt("moved")} · 失败 ${j.optInt("failed")} · " + formatTs(j.optLong("finishedAt")),
                )
            }
        }
    }
}
