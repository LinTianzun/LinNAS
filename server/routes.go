package main

import "net/http"

// apiRoute 是一行 /api/ 路由注册。把注册集中成表(而不是散落的 api.HandleFunc
// 调用),是为了让测试能枚举全部路由、逐条校验鉴权覆盖,新增接口漏鉴权会直接
// 被 route_test.go 拒绝。
type apiRoute struct {
	Method  string
	Pattern string
	Handler http.HandlerFunc
	// NoAuth 表示该路由在鉴权中间件里放行(健康检查、登录、认证状态)。
	NoAuth bool
}

// apiRoutes 返回挂在 /api/ 鉴权中间件内的全部路由,顺序即注册顺序。
func (s *Server) apiRoutes() []apiRoute {
	return []apiRoute{
		{Method: "GET", Pattern: "/api/health", Handler: s.handleHealth, NoAuth: true},
		{Method: "GET", Pattern: "/api/libs", Handler: s.handleListLibs},
		{Method: "POST", Pattern: "/api/libs", Handler: s.handleAddLib},
		{Method: "DELETE", Pattern: "/api/libs", Handler: s.handleRemoveLib},
		{Method: "GET", Pattern: "/api/disks", Handler: s.handleDisks},
		// 总览仪表盘(所有登录角色可访问)
		{Method: "GET", Pattern: "/api/overview", Handler: s.handleOverview},
		// 跨设备播放进度(按账号隔离,所有登录角色可读写自己的进度)
		{Method: "GET", Pattern: "/api/playback", Handler: s.handlePlaybackGet},
		{Method: "POST", Pattern: "/api/playback", Handler: s.handlePlaybackSet},
		{Method: "GET", Pattern: "/api/playback/recent", Handler: s.handlePlaybackRecent},
		// 存储空间分析:汇总 / 大文件 / 重复文件候选
		{Method: "GET", Pattern: "/api/storage/summary", Handler: s.handleStorageSummary},
		{Method: "GET", Pattern: "/api/storage/large", Handler: s.handleStorageLarge},
		{Method: "POST", Pattern: "/api/storage/duplicates/scan", Handler: s.handleStorageDupScan},
		{Method: "GET", Pattern: "/api/storage/duplicates", Handler: s.handleStorageDupStatus},
		// 存储空间趋势(按小时快照)与物理磁盘健康(支持 ?lib=<库ID> 按存储库过滤)
		{Method: "GET", Pattern: "/api/storage/trend", Handler: s.handleStorageTrend},
		{Method: "GET", Pattern: "/api/disks/health", Handler: s.handleDisksHealth},
		// 校验巡检(批次 2):快速/深度签名,单飞可取消,只报告不修改
		{Method: "POST", Pattern: "/api/storage/patrol/start", Handler: s.handlePatrolStart},
		{Method: "GET", Pattern: "/api/storage/patrol/status", Handler: s.handlePatrolStatus},
		{Method: "POST", Pattern: "/api/storage/patrol/cancel", Handler: s.handlePatrolCancel},
		{Method: "GET", Pattern: "/api/storage/patrol/last", Handler: s.handlePatrolLast},
		// 自动整理(批次 4):规则 CRUD、预览、执行、撤销与作业历史(仅管理员)
		{Method: "GET", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules},
		{Method: "POST", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules},
		{Method: "PUT", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRules},
		{Method: "DELETE", Pattern: "/api/organize/rules", Handler: s.handleOrganizeRuleDelete},
		{Method: "POST", Pattern: "/api/organize/preview", Handler: s.handleOrganizePreview},
		{Method: "POST", Pattern: "/api/organize/run", Handler: s.handleOrganizeRun},
		{Method: "POST", Pattern: "/api/organize/cancel", Handler: s.handleOrganizeCancel},
		{Method: "GET", Pattern: "/api/organize/status", Handler: s.handleOrganizeStatus},
		{Method: "GET", Pattern: "/api/organize/jobs", Handler: s.handleOrganizeJobs},
		{Method: "POST", Pattern: "/api/organize/undo", Handler: s.handleOrganizeUndo},
		// 告警记录:列表与标记已读(任意登录角色,只影响已读状态)
		{Method: "GET", Pattern: "/api/alerts", Handler: s.handleAlerts},
		{Method: "POST", Pattern: "/api/alerts/ack", Handler: s.handleAlertsAck},
		{Method: "GET", Pattern: "/api/ls", Handler: s.handleList},
		{Method: "GET", Pattern: "/api/size", Handler: s.handleSize},
		{Method: "GET", Pattern: "/api/info", Handler: s.handleInfo},
		{Method: "GET", Pattern: "/api/subtitle", Handler: s.handleSubtitleList},
		{Method: "GET", Pattern: "/api/subtitle/content", Handler: s.handleSubtitleContent},
		{Method: "GET", Pattern: "/api/raw", Handler: s.handleRaw},
		{Method: "GET", Pattern: "/api/stream", Handler: s.handleStream},
		{Method: "GET", Pattern: "/api/thumb", Handler: s.handleThumb},
		{Method: "GET", Pattern: "/api/search", Handler: s.handleSearch},
		// 音乐自定义歌单(按账号隔离,所有登录角色可管理自己的歌单)
		{Method: "GET", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsList},
		{Method: "POST", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsCreate},
		{Method: "PUT", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsUpdate},
		{Method: "DELETE", Pattern: "/api/music/playlists", Handler: s.handleMusicPlaylistsDelete},
		{Method: "GET", Pattern: "/api/search/content", Handler: s.handleSearchContent},
		{Method: "GET", Pattern: "/api/content/status", Handler: s.handleContentStatus},
		{Method: "GET", Pattern: "/api/media", Handler: s.handleMedia},
		{Method: "GET", Pattern: "/api/index/status", Handler: s.handleIndexStatus},
		{Method: "POST", Pattern: "/api/reindex", Handler: s.handleReindex},
		{Method: "POST", Pattern: "/api/index/refresh", Handler: s.handleIndexRefresh},
		{Method: "POST", Pattern: "/api/mkdir", Handler: s.handleMkdir},
		{Method: "POST", Pattern: "/api/rename", Handler: s.handleRename},
		{Method: "POST", Pattern: "/api/delete", Handler: s.handleDelete},
		{Method: "POST", Pattern: "/api/upload/init", Handler: s.handleUploadInit},
		{Method: "GET", Pattern: "/api/upload/status", Handler: s.handleUploadStatus},
		{Method: "POST", Pattern: "/api/upload/chunk", Handler: s.handleUploadChunk},
		{Method: "POST", Pattern: "/api/upload/complete", Handler: s.handleUploadComplete},
		{Method: "POST", Pattern: "/api/upload/abort", Handler: s.handleUploadAbort},

		// 目录选择器 / 编辑存储库 / 文件移动复制
		{Method: "GET", Pattern: "/api/fs/dirs", Handler: s.handleFsDirs},
		{Method: "POST", Pattern: "/api/fs/mkdir", Handler: s.handleFsMkdir},
		{Method: "POST", Pattern: "/api/libs/update", Handler: s.handleLibUpdate},
		{Method: "POST", Pattern: "/api/libs/media-hide", Handler: s.handleMediaHide},
		{Method: "POST", Pattern: "/api/move", Handler: s.handleMove},
		{Method: "POST", Pattern: "/api/copy", Handler: s.handleCopy},

		// 系统设置
		{Method: "GET", Pattern: "/api/settings", Handler: s.handleSettingsInfo},
		{Method: "POST", Pattern: "/api/settings", Handler: s.handleSettingsUpdate},

		// 隐私保险箱(隐藏目录 + 密码门禁)
		{Method: "GET", Pattern: "/api/vault/status", Handler: s.handleVaultStatus},
		{Method: "POST", Pattern: "/api/vault/setup", Handler: s.handleVaultSetup},
		{Method: "POST", Pattern: "/api/vault/password", Handler: s.handleVaultChangePassword},
		{Method: "POST", Pattern: "/api/vault/unlock", Handler: s.handleVaultUnlock},
		{Method: "POST", Pattern: "/api/vault/lock", Handler: s.handleVaultLock},
		{Method: "GET", Pattern: "/api/vault/ls", Handler: s.handleVaultList},
		{Method: "POST", Pattern: "/api/vault/upload", Handler: s.handleVaultUpload},
		{Method: "GET", Pattern: "/api/vault/raw", Handler: s.handleVaultRaw},
		{Method: "GET", Pattern: "/api/vault/thumb", Handler: s.handleVaultThumb},
		{Method: "POST", Pattern: "/api/vault/delete", Handler: s.handleVaultDelete},
		{Method: "POST", Pattern: "/api/vault/mkdir", Handler: s.handleVaultMkdir},
		{Method: "POST", Pattern: "/api/vault/import", Handler: s.handleVaultImport},
		{Method: "POST", Pattern: "/api/vault/export", Handler: s.handleVaultExport},
		{Method: "POST", Pattern: "/api/vault/migrate", Handler: s.handleVaultMigrate},
		// 保险箱专属传输记录(上传/下载/导入/导出),与普通操作日志分离
		{Method: "GET", Pattern: "/api/vault/transfers", Handler: s.handleVaultTransfers},

		// 设备管理
		{Method: "GET", Pattern: "/api/devices", Handler: s.handleDevices},
		{Method: "POST", Pattern: "/api/devices/clear", Handler: s.handleDevicesClear},

		// 安全:多用户 / 会话 / 操作日志 / 分享链接
		{Method: "GET", Pattern: "/api/auth/status", Handler: s.handleAuthStatus, NoAuth: true},
		{Method: "POST", Pattern: "/api/auth/login", Handler: s.handleAuthLogin, NoAuth: true},
		// 首次启动初始化向导(免鉴权:此时还没有任何账号/令牌)
		{Method: "GET", Pattern: "/api/setup/status", Handler: s.handleSetupStatus, NoAuth: true},
		{Method: "POST", Pattern: "/api/setup/complete", Handler: s.handleSetupComplete, NoAuth: true},
		{Method: "GET", Pattern: "/api/auth/me", Handler: s.handleAuthMe},
		{Method: "POST", Pattern: "/api/auth/logout", Handler: s.handleAuthLogout},
		{Method: "GET", Pattern: "/api/auth/sessions", Handler: s.handleAuthSessions},
		{Method: "POST", Pattern: "/api/auth/revoke", Handler: s.handleAuthRevoke},
		{Method: "GET", Pattern: "/api/users", Handler: s.handleUsersList},
		{Method: "POST", Pattern: "/api/users", Handler: s.handleUsersCreate},
		{Method: "DELETE", Pattern: "/api/users", Handler: s.handleUsersDelete},
		{Method: "POST", Pattern: "/api/users/update", Handler: s.handleUsersUpdate},
		{Method: "POST", Pattern: "/api/users/password", Handler: s.handleUsersPassword},
		{Method: "GET", Pattern: "/api/audit", Handler: s.handleAuditList},
		{Method: "GET", Pattern: "/api/audit/paged", Handler: s.handleAuditPaged},
		{Method: "POST", Pattern: "/api/shares", Handler: s.handleSharesCreate},
		{Method: "GET", Pattern: "/api/shares", Handler: s.handleSharesList},
		{Method: "DELETE", Pattern: "/api/shares", Handler: s.handleSharesDelete},

		// 远程访问(Tailscale)与开机自启
		{Method: "GET", Pattern: "/api/remote", Handler: s.handleRemoteInfo},
		{Method: "POST", Pattern: "/api/remote/serve", Handler: s.handleRemoteServe},
		{Method: "GET", Pattern: "/api/autostart", Handler: s.handleAutostartGet},
		{Method: "POST", Pattern: "/api/autostart", Handler: s.handleAutostartSet},

		// 回收站
		{Method: "GET", Pattern: "/api/trash", Handler: s.handleTrashList},
		{Method: "GET", Pattern: "/api/trash/thumb", Handler: s.handleTrashThumb},
		{Method: "POST", Pattern: "/api/trash/restore", Handler: s.handleTrashRestore},
		{Method: "POST", Pattern: "/api/trash/delete", Handler: s.handleTrashDelete},
		{Method: "POST", Pattern: "/api/trash/empty", Handler: s.handleTrashEmpty},

		// 维护(立即清理回收站/转码缓存,管理员)
		{Method: "POST", Pattern: "/api/maintenance/cleanup", Handler: s.handleMaintenanceCleanup},

		// 打包下载(文件夹/多选 → zip 流)
		{Method: "GET", Pattern: "/api/zip", Handler: s.handleZip},

		// Android 客户端在线更新(v1.8.0)
		{Method: "GET", Pattern: "/api/app/version", Handler: s.handleAppVersion},
		{Method: "GET", Pattern: "/api/app/apk", Handler: s.handleAppApk},

		// Wake-on-LAN 网络唤醒
		{Method: "GET", Pattern: "/api/wol", Handler: s.handleWolList},
		{Method: "POST", Pattern: "/api/wol", Handler: s.handleWolAdd},
		{Method: "DELETE", Pattern: "/api/wol", Handler: s.handleWolDelete},
		{Method: "POST", Pattern: "/api/wol/send", Handler: s.handleWolSend},

		// 移动热点(手机不在同一网络时,由电脑开热点让手机接入)
		{Method: "GET", Pattern: "/api/hotspot", Handler: s.handleHotspotStatus},
		{Method: "POST", Pattern: "/api/hotspot", Handler: s.handleHotspotAction},
		// 任意文本二维码(热点 Wi-Fi 扫码加入等)
		{Method: "GET", Pattern: "/api/qr", Handler: s.handleQRText},
		// 在服务端所在电脑打开系统设置页
		{Method: "POST", Pattern: "/api/system/open", Handler: s.handleOpenSettings},
	}
}
