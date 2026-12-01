package com.linnas.app

// ---------- 数据模型 ----------

data class Library(
    val id: String,
    val name: String,
    val path: String,
    val readOnly: Boolean = false,
    val enabled: Boolean = true,
    /** 相对库根、正斜杠路径,不在媒体库展示(M27 MediaHide)。 */
    val mediaHide: List<String> = emptyList(),
)

data class Entry(
    val name: String,
    val isDir: Boolean,
    val size: Long,
    val modTime: Long,
    /** 完整虚拟路径(媒体库/搜索结果为绝对 vpath;目录列表为空,由 basePath+name 拼)。 */
    val vpath: String? = null,
)

data class LsResp(
    val lib: Library,
    val path: String,
    val entries: List<Entry>,
    val exists: Boolean,
)

data class UploadInitResp(
    val uploadId: String,
    val received: Long,
    val chunkSize: Long,
)

data class UploadChunkResp(val received: Long)

data class UploadCompleteResp(
    val vpath: String,
    val name: String,
)

/** 已连接设备(/api/devices)。 */
data class Device(
    val id: String,
    val ip: String,
    val ua: String,
    val name: String = "",
    val alias: String = "",
    val blocked: Boolean = false,
    val online: Boolean = false,
    val first: Long,
    val last: Long,
    val count: Int,
)

/** 保险箱条目(/api/vault/ls)。 */
data class VaultEntry(
    val name: String,
    val size: Long,
    val modTime: Long,
    val isDir: Boolean,
    val path: String = "",
)

/** 磁盘/存储库剩余空间(/api/disks)。 */
data class DiskInfo(
    val id: String,
    val name: String,
    val path: String,
    val freeMB: Long,
    val totalMB: Long,
)

// ---------- 合集:按账号保存的媒体收藏集(/api/collections) ----------

/** 一个合集条目。 */
data class CollectionEntry(
    val vpath: String,
    val name: String,
    val isDir: Boolean,
    val addedAt: Long,
)

/** 一个合集(服务端 /api/collections)。 */
data class Collection(
    val id: String,
    val name: String,
    val createdAt: Long,
    val updatedAt: Long,
    val entries: List<CollectionEntry>,
)

// ---------- 对话空间:同一账号的 Web 与 Android 之间的私人收件箱 ----------

/** 对话附件(/api/space/messages 的 attachments 项)。 */
data class SpaceAttachment(
    val id: String,
    val name: String,
    val size: Long,
    val mime: String,
    val created: Long,
    val url: String = "",
)

/** 一条对话消息。seq 为服务端自增游标。 */
data class SpaceMessage(
    val seq: Long,
    val kind: String,
    val text: String,
    val sender: String,
    val clientId: String,
    /** 发送端稳定标识与可读名称,用于区分本机/对端。 */
    val deviceId: String = "",
    val deviceName: String = "",
    val platform: String = "",
    val created: Long,
    val attachments: List<SpaceAttachment> = emptyList(),
    /** 引用回复的目标 seq(0 表示非回复);replySender/replyText 为发送时服务端快照。 */
    val replyTo: Long = 0,
    val replySender: String = "",
    val replyText: String = "",
)

/** GET /api/space/messages 的响应。latest 是当前账号的最大 seq。 */
data class SpaceListResp(
    val messages: List<SpaceMessage>,
    val latest: Long,
    /** 搜索关键词回显(仅带 q 查询时由服务端返回)。 */
    val query: String = "",
    /** 搜索命中条数(仅带 q 查询时由服务端返回)。 */
    val total: Long = 0,
)

/** GET /api/space/status:本机未读 + 当前账号容量。 */
data class SpaceStatus(
    val latest: Long,
    val readSeq: Long,
    val unread: Long,
    val messageCount: Long,
    val attachmentBytes: Long,
    val quotaBytes: Long,
    val maxFileBytes: Long,
    val retentionDays: Int,
)

data class SpaceCleanupResp(
    val deletedMessages: Long,
    val deletedAttachments: Long,
    val freedBytes: Long,
    val status: SpaceStatus,
)

/** 未读入口角标;0 / 非法值隐藏,超过 99 显示 99+。 */
fun spaceUnreadBadge(unread: Long): String = when {
    unread <= 0 -> ""
    unread > 99 -> "99+"
    else -> unread.toString()
}

/** 引用摘要:合并空白并截断,空正文(纯附件)以 [附件] 代替,与服务端快照一致。 */
fun spaceReplySnippet(text: String, limit: Int = 60): String {
    val clean = text.trim().replace(Regex("\\s+"), " ")
    if (clean.isEmpty()) return "[附件]"
    if (clean.length <= limit) return clean
    return clean.take(limit.coerceAtLeast(1) - 1) + "…"
}

/** 搜索命中摘要:围绕首个命中位置截取上下文,两端超长时补省略号。 */
fun spaceSearchSnippet(text: String, query: String, limit: Int = 60): String {
    val clean = text.trim().replace(Regex("\\s+"), " ")
    if (clean.isEmpty()) return "[附件]"
    val max = limit.coerceAtLeast(1)
    if (clean.length <= max) return clean
    val idx = clean.indexOf(query, ignoreCase = true)
    if (idx < 0) return clean.take(max - 1) + "…"
    val start = (idx - max / 3).coerceIn(0, (clean.length - max).coerceAtLeast(0))
    val end = (start + max).coerceAtMost(clean.length)
    return buildString {
        if (start > 0) append('…')
        append(clean, start, end)
        if (end < clean.length) append('…')
    }
}

/** 引用条发送者展示名:服务端快照优先,缺失时按原消息是否本机回退。 */
fun spaceReplySenderLabel(
    replySender: String,
    originalMine: Boolean?,
    fallback: String = "原消息",
): String = replySender.ifBlank { if (originalMine == true) "我" else fallback }

// ---------- M7 多用户 / 回收站 / 分享 ----------

/** 登录响应(/api/auth/login)。 */
data class LoginResp(
    val token: String,
    val username: String,
    val role: String,
    val idleLockMinutes: Int,
)

/** 当前会话(/api/auth/me)。 */
data class MeResp(
    val username: String,
    val role: String,
    val multiUser: Boolean,
    val idleLockMinutes: Int,
)

/** 服务器端用户(/api/users)。 */
data class ServerUser(
    val id: String,
    val username: String,
    val role: String,
    val createdAt: Long,
    val disabled: Boolean,
)

/** 活跃会话(/api/auth/sessions);id 为 token 前 6 位。 */
data class SessionInfo(
    val id: String,
    val userId: Long,
    val username: String,
    val role: String,
    val ip: String,
    val created: Long,
    val lastSeen: Long,
    val current: Boolean,
)

/** 网络唤醒主机(/api/wol)。 */
data class WolHost(
    val id: String,
    val name: String,
    val mac: String,
)

/** 回收站条目(/api/trash)。 */
data class TrashItem(
    val id: String,
    val name: String,
    val origPath: String,
    val libId: String,
    val size: Long,
    val modTime: Long,
    val isDir: Boolean,
    val trashedAt: Long,
)

/** 分享链接(/api/shares)。 */
data class Share(
    val id: String,
    val vpath: String,
    val name: String,
    val isDir: Boolean,
    val createdBy: String,
    val createdAt: Long,
    val expiresAt: Long, // 0 = 永久
    val hasPassword: Boolean = false,
    val allowDownload: Boolean = false,
)

/** 操作日志条目(/api/audit)。 */
data class AuditEntry(
    val time: Long,
    val user: String,
    val ip: String,
    val action: String,
    val method: String,
    val path: String,
    val target: String,
    val status: Int,
)

// ---------- P1 详情 / 字幕 ----------

/** 文件或目录详情(/api/info):目录给统计,媒体给 ffprobe 信息。 */
data class FileInfo(
    val name: String,
    val path: String,
    val isDir: Boolean,
    val size: Long,
    val modTime: Long,
    val kind: String,
    val ext: String,
    val files: Long,
    val dirs: Long,
    val totalBytes: Long,
    val width: Int,
    val height: Int,
    val duration: Double,
    val bitRate: Long,
    val videoCodec: String,
    val audioCodec: String,
    val fps: Double,
)

/** 一条可用字幕轨(/api/subtitle)。 */
data class SubtitleTrack(
    val label: String,
    val lang: String,
    val name: String,
    val url: String,
)

// ---------- 服务器配置(单服务器,M2 简化) ----------

object ServerConfig {
    var baseUrl: String
        get() = Prefs.get("base_url", "")
        set(v) = Prefs.set("base_url", v)

    var token: String
        get() = Prefs.get("token", "")
        set(v) = Prefs.set("token", v)

    /** M7 多用户会话 token;非空时请求改带 X-Token header(会话优先于口令)。 */
    var sessionToken: String
        get() = Prefs.get("session_token", "")
        set(v) = Prefs.set("session_token", v)

    /** 当前登录用户名(多用户模式)。 */
    var sessionUser: String
        get() = Prefs.get("session_user", "")
        set(v) = Prefs.set("session_user", v)

    /** 当前登录角色:admin / user / viewer。 */
    var sessionRole: String
        get() = Prefs.get("session_role", "")
        set(v) = Prefs.set("session_role", v)

    /** 是否处于多用户模式(由 /api/auth/status 探测)。 */
    var multiUser: Boolean
        get() = Prefs.getBool("multi_user", false)
        set(v) = Prefs.setBool("multi_user", v)

    /** 清除本地会话(退出登录 / 会话失效时)。 */
    fun clearSession() = Prefs.clearSession()

    /** baseUrl 去掉协议与结尾斜杠后的 host(:port),用于展示;地址为空返回 ""。 */
    fun host(): String = baseUrl.trim()
        .removePrefix("https://").removePrefix("http://").trimEnd('/')

    /**
     * 界面展示用服务器名:优先服务端自定义显示名(如「客厅NAS」),再拼 host;
     * 没有自定义名时退化为 host;两者都空返回 ""。用于替代过去直接显示 IP。
     */
    fun displayLabel(): String {
        val name = Prefs.serverNameFor(baseUrl).trim()
        val h = host()
        return when {
            name.isNotBlank() && h.isNotBlank() -> "$name · $h"
            name.isNotBlank() -> name
            else -> h
        }
    }
}

/** 归档解压任务进度(/api/zip/extract/status);ZIP / TAR / TAR.GZ / TGZ / GZ 共用。 */
data class ArchiveJob(
    val id: String,
    /** running / done / error / canceled */
    val state: String,
    val done: Int,
    val total: Int,
    val error: String,
)
