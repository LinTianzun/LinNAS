package com.linnas.app.transfer

import com.linnas.app.SpeedMeter
import com.linnas.app.TransferFormat
import com.linnas.app.upload.UploadService

/**
 * 上传行展示模型(纯数据) —— 把 MainActivity.renderUploads 里的
 * 「任务状态 → 文案/进度/按钮」计算抽成纯函数,视图层只负责渲染模型。
 */
data class UploadRowUi(
    val name: String,
    /** 状态文案:"已完成" / "失败 …" / "上传中 42%" 等。 */
    val stateText: String,
    /** 速度文案(卡片左下角独立展示);无速度时为空串。 */
    val speedText: String,
    /** 进度百分比 0-100(完成时恒为 100)。 */
    val pct: Int,
    /** 是否显示进度条(完成后隐藏)。 */
    val showBar: Boolean,
    /** 是否显示操作按钮(未完成才显示)。 */
    val showAction: Boolean,
    /** 操作按钮文案:暂停 / 继续 / 重试 / 取消。 */
    val actionLabel: String,
)

/**
 * 上传行装配器:接受任务原始字段(而非 Task 对象,便于纯 JVM 单测),
 * 速度经调用方维护的 [SpeedMeter] 滚动窗口计算(每个任务名一个实例)。
 */
object UploadRows {

    fun build(
        name: String,
        state: String,
        sent: Long,
        size: Long,
        meter: SpeedMeter,
        nowMs: Long,
    ): UploadRowUi {
        val pct = if (size > 0) ((sent * 100) / size).toInt() else 0
        val bps = meter.update(nowMs, sent)
        val done = state == UploadService.ST_DONE
        val failed = state.startsWith("失败")
        val stateText = when {
            done -> "已完成"
            failed -> state
            // 详细进度:上传中 42% · 5.0 MB / 100.0 MB
            size > 0 -> "$state $pct% · ${TransferFormat.size(sent)} / ${TransferFormat.size(size)}"
            else -> "$state $pct%"
        }
        val speedText = if (!done && !failed && bps > 0) SpeedMeter.format(bps) else ""
        val actionable = !done
        val actionLabel = when {
            state == UploadService.ST_RUNNING || state == UploadService.ST_QUEUED -> "暂停"
            state == UploadService.ST_PAUSED -> "继续"
            failed -> "重试"
            else -> "取消"
        }
        return UploadRowUi(
            name = name,
            stateText = stateText,
            speedText = speedText,
            pct = if (done) 100 else pct,
            showBar = !done,
            showAction = actionable,
            actionLabel = actionLabel,
        )
    }
}
