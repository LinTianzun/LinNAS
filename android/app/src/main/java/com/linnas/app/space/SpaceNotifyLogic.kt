package com.linnas.app.space

import com.linnas.app.SpaceMessage
import com.linnas.app.SpaceStatus
import com.linnas.app.spaceReplySnippet

/** 账号绑定键:服务器地址 + 用户名,用于检测切换账号并重置通知游标。 */
fun spaceNotifyAccountKey(baseUrl: String, user: String): String =
    "${baseUrl.trim().trimEnd('/').lowercase()}|${user.trim().lowercase()}"

/** 已绑定账号与当前账号不同才重置;空绑定视为首次使用,不需要清游标。 */
fun spaceNotifyNeedsReset(bound: String, current: String): Boolean =
    bound.isNotBlank() && bound != current

/** 服务端有未读且最新游标超过本地已通知游标时才拉取。 */
fun shouldFetchSpaceNotify(status: SpaceStatus, notifiedCursor: Long): Boolean =
    status.unread > 0 && status.latest > notifiedCursor

/** 过滤本机自己发送的消息;本地设备 ID 未知时不过滤。 */
fun incomingSpaceMessages(messages: List<SpaceMessage>, localDeviceId: String): List<SpaceMessage> =
    if (localDeviceId.isBlank()) messages
    else messages.filter { it.deviceId != localDeviceId }

/** 聚合通知标题。 */
fun spaceNotifyTitle(count: Int): String = "对话空间 · $count 条新消息"

/** 聚合通知正文:最近一条的发送者 + 正文(纯附件消息展示附件名)。 */
fun spaceNotifyBody(latest: SpaceMessage): String {
    val sender = latest.sender.ifBlank { latest.deviceName.ifBlank { "对方" } }
    val summary = latest.text.ifBlank {
        latest.attachments.joinToString("、") { it.name }.ifBlank { "[附件]" }
    }
    return "$sender：${spaceReplySnippet(summary, 60)}"
}

/**
 * 下一轮已通知游标:即使新消息全部来自本机,也推进到服务端最新值,
 * 避免同一批消息每次后台检查都被重复拉取。
 */
fun nextSpaceNotifyCursor(
    previous: Long,
    status: SpaceStatus,
    messages: List<SpaceMessage>,
): Long = maxOf(previous, status.latest, messages.maxOfOrNull { it.seq } ?: 0L)
