package main

import "net/http"

// apiRouteRole 编码某条 /api/ 路由的最低角色要求。
// 该值与 route_test.go 的授权矩阵一一对应:
//
//	roleAny   = user/viewer 均可(含只读端点与账号私有数据)
//	roleUser  = 仅 user 可访问,viewer 拒绝
//	roleAdmin = 仅 admin 可访问,user/viewer 均拒绝
//	roleUnknown = 零值,表示路由未声明角色;authorize 对此默认拒绝(fail-closed),
//	              新增路由必须显式声明角色,否则 route_test.go 会报错。
type apiRouteRole int

const (
	roleUnknown apiRouteRole = iota
	roleAny
	roleUser
	roleAdmin
)

func (r apiRouteRole) String() string {
	switch r {
	case roleAny:
		return "any"
	case roleUser:
		return "user"
	case roleAdmin:
		return "admin"
	default:
		return "unknown"
	}
}

// apiRoute 是一行 /api/ 路由注册。把注册集中成表(而不是散落的 api.HandleFunc
// 调用),是为了让测试能枚举全部路由、逐条校验鉴权覆盖,新增接口漏鉴权会直接
// 被 route_test.go 拒绝。
type apiRoute struct {
	Method  string
	Pattern string
	Handler http.HandlerFunc
	// NoAuth 表示该路由在鉴权中间件里放行(健康检查、登录、认证状态)。
	NoAuth bool
	// Role 是该路由的最低角色要求,是 authorize 的唯一决策来源。
	Role apiRouteRole
}

// apiRoutes 返回挂在 /api/ 鉴权中间件内的全部路由,顺序即注册顺序。
func (s *Server) apiRoutes() []apiRoute {
	return []apiRoute{
		{Method: "GET", Pattern: "/api/health", Handler: s.handleHealth, NoAuth: true, Role: roleAny},
		{Method: "GET", Pattern: "/api/libs", Handler: s.handleListLibs, Role: roleAny},
		{Method: "POST", Pattern: "/api/libs", Handler: s.handleAddLib, Role: roleAdmin},
		{Method: "DELETE", Pattern: "/api/libs", Handler: s.handleRemoveLib, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/disks", Handler: s.handleDisks, Role: roleAny},
		// 总览仪表盘(所有登录角色可访问)
		{Method: "GET", Pattern: "/api/overview", Handler: s.handleOverview, Role: roleAny},
		// 跨设备播放进度(按账号隔离,所有登录角色可读写自己的进度)
		{Method: "GET", Pattern: "/api/playback", Handler: s.handlePlaybackGet, Role: roleAny},
		{Method: "POST", Pattern: "/api/playback", Handler: s.handlePlaybackSet, Role: roleAny},
		{Method: "GET", Pattern: "/api/playback/recent", Handler: s.handlePlaybackRecent, Role: roleAny},
		// 相册备份偏好(按账号保存备份目录与已备份指纹,重装 App 后可恢复)
		{Method: "GET", Pattern: "/api/backup/prefs", Handler: s.handleBackupPrefsGet, Role: roleAny},
		{Method: "POST", Pattern: "/api/backup/prefs", Handler: s.handleBackupPrefsSet, Role: roleAny},
		{Method: "POST", Pattern: "/api/backup/exists", Handler: s.handleBackupExists, Role: roleAny},
		// 存储空间分析:汇总 / 大文件 / 重复文件候选
		{Method: "GET", Pattern: "/api/storage/summary", Handler: s.handleStorageSummary, Role: roleAny},
		{Method: "GET", Pattern: "/api/storage/large", Handler: s.handleStorageLarge, Role: roleAny},
		{Method: "POST", Pattern: "/api/storage/duplicates/scan", Handler: s.handleStorageDupScan, Role: roleUser},
		{Method: "GET", Pattern: "/api/storage/duplicates", Handler: s.handleStorageDupStatus, Role: roleAny},
		// 空间构成:按顶层目录或文件类型聚合体积(支持 ?group=dir|kind&lib=&path=&limit= 二级下钻)
		{Method: "GET", Pattern: "/api/storage/breakdown", Handler: s.handleStorageBreakdown, Role: roleAny},
		// 存储空间趋势(按小时快照)与物理磁盘健康(支持 ?lib=<库ID> 按存储库过滤)
		{Method: "GET", Pattern: "/api/storage/trend", Handler: s.handleStorageTrend, Role: roleAny},
		{Method: "GET", Pattern: "/api/disks/health", Handler: s.handleDisksHealth, Role: roleAny},
		// 校验巡检(批次 2):快速/深度签名,单飞可取消,只报告不修改
		{Method: "POST", Pattern: "/api/storage/patrol/start", Handler: s.handlePatrolStart, Role: roleUser},
		{Method: "GET", Pattern: "/api/storage/patrol/status", Handler: s.handlePatrolStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/storage/patrol/cancel", Handler: s.handlePatrolCancel, Role: roleUser},
		{Method: "GET", Pattern: "/api/storage/patrol/last", Handler: s.handlePatrolLast, Role: roleAny},
		// 自动整理(批次 4):规则 CRUD、预览、执行、撤销与作业历史(仅管理员)
		{Method: "GET", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules, Role: roleAdmin},
		{Method: "PUT", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules, Role: roleAdmin},
		{Method: "DELETE", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRuleDelete, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/organize/preview", Handler: s.handleOrganizePreview, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/organize/run", Handler: s.handleOrganizeRun, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/organize/cancel", Handler: s.handleOrganizeCancel, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/organize/status", Handler: s.handleOrganizeStatus, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/organize/jobs", Handler: s.handleOrganizeJobs, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/organize/undo", Handler: s.handleOrganizeUndo, Role: roleAdmin},
		// 告警记录:列表与标记已读(任意登录角色,只影响已读状态)
		{Method: "GET", Pattern: "/api/alerts", Handler: s.handleAlerts, Role: roleAny},
		{Method: "POST", Pattern: "/api/alerts/ack", Handler: s.handleAlertsAck, Role: roleAny},
		{Method: "GET", Pattern: "/api/notifications", Handler: s.handleNotifications, Role: roleAny},
		{Method: "GET", Pattern: "/api/inbox", Handler: s.handleInboxList, Role: roleAny},
		{Method: "POST", Pattern: "/api/inbox", Handler: s.handleInboxCreate, Role: roleAny},
		{Method: "DELETE", Pattern: "/api/inbox", Handler: s.handleInboxDelete, Role: roleAny},
		{Method: "POST", Pattern: "/api/inbox/archive", Handler: s.handleInboxArchive, Role: roleAny},
		{Method: "POST", Pattern: "/api/inbox/discard", Handler: s.handleInboxDiscard, Role: roleAny},
		{Method: "GET", Pattern: "/api/system/backup/status", Handler: s.handleBackupStatus, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/system/backup/run", Handler: s.handleBackupRun, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/system/backup/verify", Handler: s.handleBackupVerify, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/ls", Handler: s.handleList, Role: roleAny},
		{Method: "GET", Pattern: "/api/size", Handler: s.handleSize, Role: roleAny},
		{Method: "GET", Pattern: "/api/info", Handler: s.handleInfo, Role: roleAny},
		{Method: "GET", Pattern: "/api/subtitle", Handler: s.handleSubtitleList, Role: roleAny},
		{Method: "GET", Pattern: "/api/subtitle/content", Handler: s.handleSubtitleContent, Role: roleAny},
		{Method: "GET", Pattern: "/api/raw", Handler: s.handleRaw, Role: roleAny},
		{Method: "GET", Pattern: "/api/stream", Handler: s.handleStream, Role: roleAny},
		{Method: "GET", Pattern: "/api/thumb", Handler: s.handleThumb, Role: roleAny},
		{Method: "GET", Pattern: "/api/search", Handler: s.handleSearch, Role: roleAny},
		// 音乐自定义歌单(按账号隔离,所有登录角色可管理自己的歌单)
		{Method: "GET", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsList, Role: roleAny},
		{Method: "POST", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsCreate, Role: roleAny},
		{Method: "PUT", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsUpdate, Role: roleAny},
		{Method: "DELETE", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsDelete, Role: roleAny},

		// 合集:按账号保存的媒体收藏集(跨设备同步)
		{Method: "GET", Pattern: "/api/collections", Handler: s.handleCollectionsList, Role: roleAny},
		{Method: "POST", Pattern: "/api/collections", Handler: s.handleCollectionsCreate, Role: roleAny},
		{Method: "POST", Pattern: "/api/collections/update", Handler: s.handleCollectionsUpdate, Role: roleAny},
		{Method: "POST", Pattern: "/api/collections/delete", Handler: s.handleCollectionsDelete, Role: roleAny},
		{Method: "POST", Pattern: "/api/collections/entries", Handler: s.handleCollectionsEntriesAdd, Role: roleAny},
		{Method: "POST", Pattern: "/api/collections/entries/remove", Handler: s.handleCollectionsEntriesRemove, Role: roleAny},
		{Method: "GET", Pattern: "/api/collections/media", Handler: s.handleCollectionsMedia, Role: roleAny},

		// 对话空间:同一账号 Web / Android 之间的私人消息与附件。
		{Method: "GET", Pattern: "/api/space/messages", Handler: s.handleSpaceMessages, Role: roleAny},
		{Method: "GET", Pattern: "/api/space/events", Handler: s.handleSpaceEvents, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/messages", Handler: s.handleSpaceSend, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/share", Handler: s.handleSpaceShare, Role: roleAny},
		{Method: "GET", Pattern: "/api/space/status", Handler: s.handleSpaceStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/read", Handler: s.handleSpaceRead, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/cleanup", Handler: s.handleSpaceCleanup, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/messages/delete", Handler: s.handleSpaceDelete, Role: roleAny},
		{Method: "GET", Pattern: "/api/space/attachment", Handler: s.handleSpaceAttachment, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/attachments/save", Handler: s.handleSpaceAttachmentSave, Role: roleAny},
		{Method: "POST", Pattern: "/api/space/upload/init", Handler: s.handleSpaceUploadInit, Role: roleAny},

		{Method: "GET", Pattern: "/api/search/content", Handler: s.handleSearchContent, Role: roleAny},
		{Method: "GET", Pattern: "/api/content/status", Handler: s.handleContentStatus, Role: roleAny},
		{Method: "GET", Pattern: "/api/media", Handler: s.handleMedia, Role: roleAny},
		{Method: "GET", Pattern: "/api/index/status", Handler: s.handleIndexStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/reindex", Handler: s.handleReindex, Role: roleUser},
		{Method: "POST", Pattern: "/api/index/refresh", Handler: s.handleIndexRefresh, Role: roleUser},
		{Method: "POST", Pattern: "/api/mkdir", Handler: s.handleMkdir, Role: roleUser},
		{Method: "POST", Pattern: "/api/rename", Handler: s.handleRename, Role: roleUser},
		{Method: "POST", Pattern: "/api/delete", Handler: s.handleDelete, Role: roleUser},
		{Method: "POST", Pattern: "/api/upload/init", Handler: s.handleUploadInit, Role: roleUser},
		{Method: "GET", Pattern: "/api/upload/status", Handler: s.handleUploadStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/upload/chunk", Handler: s.handleUploadChunk, Role: roleUser},
		{Method: "POST", Pattern: "/api/upload/complete", Handler: s.handleUploadComplete, Role: roleUser},
		{Method: "POST", Pattern: "/api/upload/abort", Handler: s.handleUploadAbort, Role: roleUser},

		// 目录选择器 / 编辑存储库 / 文件移动复制
		{Method: "GET", Pattern: "/api/fs/dirs", Handler: s.handleFsDirs, Role: roleAny},
		{Method: "POST", Pattern: "/api/fs/mkdir", Handler: s.handleFsMkdir, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/libs/update", Handler: s.handleLibUpdate, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/libs/media-hide", Handler: s.handleMediaHide, Role: roleUser},
		{Method: "POST", Pattern: "/api/move", Handler: s.handleMove, Role: roleUser},
		{Method: "POST", Pattern: "/api/copy", Handler: s.handleCopy, Role: roleUser},

		// 系统设置
		{Method: "GET", Pattern: "/api/settings", Handler: s.handleSettingsInfo, Role: roleAny},
		{Method: "POST", Pattern: "/api/settings", Handler: s.handleSettingsUpdate, Role: roleAdmin},

		// 隐私保险箱(隐藏目录 + 密码门禁)
		{Method: "GET", Pattern: "/api/vault/status", Handler: s.handleVaultStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/vault/setup", Handler: s.handleVaultSetup, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/password", Handler: s.handleVaultChangePassword, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/unlock", Handler: s.handleVaultUnlock, Role: roleAny},
		{Method: "POST", Pattern: "/api/vault/lock", Handler: s.handleVaultLock, Role: roleAny},
		{Method: "GET", Pattern: "/api/vault/ls", Handler: s.handleVaultList, Role: roleAny},
		{Method: "POST", Pattern: "/api/vault/upload", Handler: s.handleVaultUpload, Role: roleUser},
		{Method: "GET", Pattern: "/api/vault/raw", Handler: s.handleVaultRaw, Role: roleAny},
		{Method: "GET", Pattern: "/api/vault/thumb", Handler: s.handleVaultThumb, Role: roleAny},
		{Method: "POST", Pattern: "/api/vault/delete", Handler: s.handleVaultDelete, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/mkdir", Handler: s.handleVaultMkdir, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/import", Handler: s.handleVaultImport, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/export", Handler: s.handleVaultExport, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/migrate", Handler: s.handleVaultMigrate, Role: roleUser},
		{Method: "GET", Pattern: "/api/vault/tasks", Handler: s.handleVaultTaskList, Role: roleAny},
		{Method: "GET", Pattern: "/api/vault/task", Handler: s.handleVaultTaskGet, Role: roleAny},
		{Method: "POST", Pattern: "/api/vault/rename", Handler: s.handleVaultRename, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/move", Handler: s.handleVaultMove, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/copy", Handler: s.handleVaultCopy, Role: roleUser},
		{Method: "POST", Pattern: "/api/vault/info", Handler: s.handleVaultInfo, Role: roleUser},
		{Method: "GET", Pattern: "/api/vault/zip", Handler: s.handleVaultZip, Role: roleAny},
		// 保险箱专属传输记录(上传/下载/导入/导出),与普通操作日志分离
		{Method: "GET", Pattern: "/api/vault/transfers", Handler: s.handleVaultTransfers, Role: roleAny},

		// 设备管理
		{Method: "GET", Pattern: "/api/devices", Handler: s.handleDevices, Role: roleAny},
		{Method: "POST", Pattern: "/api/devices/clear", Handler: s.handleDevicesClear, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/devices/update", Handler: s.handleDevicesUpdate, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/devices/kick", Handler: s.handleDeviceKick, Role: roleAdmin},

		// 安全:多用户 / 会话 / 操作日志 / 分享链接
		{Method: "GET", Pattern: "/api/auth/status", Handler: s.handleAuthStatus, NoAuth: true, Role: roleAny},
		{Method: "POST", Pattern: "/api/auth/login", Handler: s.handleAuthLogin, NoAuth: true, Role: roleAny},
		{Method: "POST", Pattern: "/api/register", Handler: s.handleRegister, NoAuth: true, Role: roleAny},
		// 首次启动初始化向导(免鉴权:此时还没有任何账号/令牌)
		{Method: "GET", Pattern: "/api/setup/status", Handler: s.handleSetupStatus, NoAuth: true, Role: roleAny},
		{Method: "POST", Pattern: "/api/setup/complete", Handler: s.handleSetupComplete, NoAuth: true, Role: roleAny},
		{Method: "GET", Pattern: "/api/auth/me", Handler: s.handleAuthMe, Role: roleAny},
		{Method: "POST", Pattern: "/api/auth/logout", Handler: s.handleAuthLogout, Role: roleAny},
		{Method: "GET", Pattern: "/api/auth/sessions", Handler: s.handleAuthSessions, Role: roleAny},
		{Method: "POST", Pattern: "/api/auth/revoke", Handler: s.handleAuthRevoke, Role: roleAny},
		{Method: "GET", Pattern: "/api/users", Handler: s.handleUsersList, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/users", Handler: s.handleUsersCreate, Role: roleAdmin},
		{Method: "DELETE", Pattern: "/api/users", Handler: s.handleUsersDelete, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/users/update", Handler: s.handleUsersUpdate, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/users/password", Handler: s.handleUsersPassword, Role: roleAny},
		{Method: "GET", Pattern: "/api/audit", Handler: s.handleAuditList, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/audit/paged", Handler: s.handleAuditPaged, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/shares", Handler: s.handleSharesCreate, Role: roleUser},
		{Method: "GET", Pattern: "/api/shares", Handler: s.handleSharesList, Role: roleAny},
		{Method: "DELETE", Pattern: "/api/shares", Handler: s.handleSharesDelete, Role: roleUser},

		// 远程访问(Tailscale)与开机自启
		{Method: "GET", Pattern: "/api/remote", Handler: s.handleRemoteInfo, Role: roleAny},
		{Method: "POST", Pattern: "/api/remote/serve", Handler: s.handleRemoteServe, Role: roleAdmin},
		{Method: "GET", Pattern: "/api/autostart", Handler: s.handleAutostartGet, Role: roleAny},
		{Method: "POST", Pattern: "/api/autostart", Handler: s.handleAutostartSet, Role: roleAdmin},

		// 回收站
		{Method: "GET", Pattern: "/api/trash", Handler: s.handleTrashList, Role: roleAny},
		{Method: "GET", Pattern: "/api/trash/thumb", Handler: s.handleTrashThumb, Role: roleAny},
		{Method: "POST", Pattern: "/api/trash/restore", Handler: s.handleTrashRestore, Role: roleUser},
		{Method: "POST", Pattern: "/api/trash/delete", Handler: s.handleTrashDelete, Role: roleUser},
		{Method: "POST", Pattern: "/api/trash/empty", Handler: s.handleTrashEmpty, Role: roleUser},

		// 维护(立即清理回收站/转码缓存,管理员)
		{Method: "POST", Pattern: "/api/maintenance/cleanup", Handler: s.handleMaintenanceCleanup, Role: roleAdmin},

		// 打包下载(文件夹/多选 → zip 流)
		{Method: "GET", Pattern: "/api/zip", Handler: s.handleZip, Role: roleAny},
		// 归档预览与安全解压(ZIP / TAR / TAR.GZ / TGZ / GZ)
		{Method: "GET", Pattern: "/api/zip/list", Handler: s.handleZipList, Role: roleAny},
		{Method: "POST", Pattern: "/api/zip/extract", Handler: s.handleZipExtract, Role: roleAny},
		{Method: "GET", Pattern: "/api/zip/extract/status", Handler: s.handleZipExtractStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/zip/extract/cancel", Handler: s.handleZipExtractCancel, Role: roleAny},

		// Android 客户端在线更新(v1.8.0)
		{Method: "GET", Pattern: "/api/app/version", Handler: s.handleAppVersion, Role: roleAny},
		{Method: "GET", Pattern: "/api/app/apk", Handler: s.handleAppApk, Role: roleAny},

		// Wake-on-LAN 网络唤醒
		{Method: "GET", Pattern: "/api/wol", Handler: s.handleWolList, Role: roleAny},
		{Method: "POST", Pattern: "/api/wol", Handler: s.handleWolAdd, Role: roleAdmin},
		{Method: "DELETE", Pattern: "/api/wol", Handler: s.handleWolDelete, Role: roleAdmin},
		{Method: "POST", Pattern: "/api/wol/send", Handler: s.handleWolSend, Role: roleAdmin},

		// 移动热点(手机不在同一网络时,由电脑开热点让手机接入)
		{Method: "GET", Pattern: "/api/hotspot", Handler: s.handleHotspotStatus, Role: roleAny},
		{Method: "POST", Pattern: "/api/hotspot", Handler: s.handleHotspotAction, Role: roleUser},
		// 任意文本二维码(热点 Wi-Fi 扫码加入等)
		{Method: "GET", Pattern: "/api/qr", Handler: s.handleQRText, Role: roleAny},
		// 在服务端所在电脑打开系统设置页
		{Method: "POST", Pattern: "/api/system/open", Handler: s.handleOpenSettings, Role: roleUser},
	}
}
