package com.linnas.app

import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/**
 * 告警中心:空间/健康告警列表 + 单条 / 全部标记已读。
 * 数据来自 /api/alerts(与总览页同源);已恢复的告警仍保留展示,标「已恢复」。
 */
class AlertsActivity : ScreenScaffold() {

    private var unread = 0
    private var items: List<JSONObject> = emptyList()

    override fun title() = "告警中心"

    override fun onCreateScreen() {
        addHeaderAction("全部已读") { ackAll() }
        addHeaderAction("刷新") { load() }
        load()
    }

    private fun load() {
        clearContent()
        addLoading()
        lifecycleScope.launch {
            val resp = try {
                withContext(Dispatchers.IO) { client.alerts() }
            } catch (e: Exception) {
                clearContent()
                addEmptyState("读取失败", e.message ?: "无法获取告警列表")
                return@launch
            }
            unread = resp.optInt("unread")
            val arr: JSONArray = resp.optJSONArray("items") ?: JSONArray()
            items = (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
            render()
        }
    }

    private fun render() {
        clearContent()
        val active = items.count { it.optBoolean("active") }

        addSectionHeader("概览")
        addIconRow(
            R.drawable.ic_history,
            "告警状态",
            "共 ${items.size} 条 · 生效中 $active 条",
            value = if (unread > 0) "未读 $unread" else "全部已读",
            tintAttr = if (unread > 0) R.attr.lDanger else R.attr.lPrimary,
        )

        addSectionHeader("告警列表")
        if (items.isEmpty()) {
            addEmptyState("暂无告警", "磁盘空间或健康出现异常时,告警会出现在这里")
            return
        }
        for (a in items) {
            val isActive = a.optBoolean("active")
            val acked = a.optBoolean("acked")
            val level = a.optString("level")
            val libId = a.optString("libId")
            val subtitle = buildString {
                append(if (isActive) "生效中" else "已恢复")
                append(" · ").append(formatTs(a.optLong("lastAt")))
                if (libId.isNotBlank()) append(" · ").append(libId)
            }
            addIconRow(
                R.drawable.ic_info,
                a.optString("text").ifBlank { "空间告警" },
                subtitle = subtitle,
                value = if (acked) "已读" else "未读",
                tintAttr = when {
                    isActive && level == "warn" -> R.attr.lDanger
                    isActive -> R.attr.lPrimary
                    else -> R.attr.lTextDim
                },
            ) { onItemClick(a, acked) }
        }
    }

    private fun onItemClick(a: JSONObject, acked: Boolean) {
        if (!acked) {
            // 未读:点击即标记该条已读,与服务端 ack 语义一致。
            val id = a.optString("id")
            if (id.isBlank()) return
            lifecycleScope.launch {
                try {
                    withContext(Dispatchers.IO) { client.ackAlerts(listOf(id)) }
                    load()
                } catch (e: Exception) {
                    toast("标记失败: ${e.message}")
                }
            }
            return
        }
        val sheet = Sheet(this, a.optString("text").ifBlank { "告警详情" })
        sheet.keyValue("级别", if (a.optString("level") == "warn") "警告" else "提示")
        sheet.keyValue("状态", if (a.optBoolean("active")) "生效中" else "已恢复")
        sheet.keyValue("首次出现", formatTs(a.optLong("firstAt")))
        sheet.keyValue("最近出现", formatTs(a.optLong("lastAt")))
        if (a.optString("libId").isNotBlank()) sheet.keyValue("存储库", a.optString("libId"))
        sheet.keyValue("标识", a.optString("id"), mono = true)
        sheet.tonal("关闭") { sheet.dismiss() }
        sheet.show()
    }

    private fun ackAll() {
        if (unread <= 0) {
            toast("暂无未读告警")
            return
        }
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { client.ackAlerts(emptyList(), all = true) }
                toast("已全部标记为已读")
                load()
            } catch (e: Exception) {
                toast("标记失败: ${e.message}")
            }
        }
    }
}
