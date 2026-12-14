# LinNAS 路线图与任务清单（ROADMAP BACKLOG）

> 更新：2026-11-28 ｜ 基线：Windows 服务端 **1.9.1** / Android **1.8.15**（versionCode 24）
> 本文件把「还能做什么」整理成可执行任务：优先级、最小可交付、验收标准、涉及文件、依赖与建议排期。
> 方向性构想见 [FEATURE_ROADMAP.md](FEATURE_ROADMAP.md)；已完成历史见 [PLAN.md](../PLAN.md) 与 [TASK_HISTORY.md](TASK_HISTORY.md)；当前状态见 [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)。

## 0. 使用说明

- **优先级**：**P0** 发布门槛 ｜ **P1** 高价值功能 ｜ **P2** 质量 / 体验 ｜ **P3** 可选
- **状态**：待办 / 进行中 / 已完成 / 暂缓
- **工作量**（单人粗估）：`S` ≤ 1 天 ｜ `M` 2–4 天 ｜ `L` 1–2 周 ｜ `XL` > 2 周
- **完成定义（DoD）**：代码 + 对应测试 + 文档（README / PLAN / CHANGELOG 按需）+ 验收标准逐条通过；完成后在 [TASK_HISTORY.md](TASK_HISTORY.md) 记一条，并把本项状态改为「已完成」。

## 1. 当前基线

| 项 | 现状 |
|---|---|
| 服务端 | 1.8.4（`server/config.go` 的 `Version`），单 exe、内嵌 Web UI、纯 Go SQLite |
| Android | 1.8.11 / versionCode 20（`android/app/build.gradle.kts`），debug 签名 |
| 测试 | Go 26 个 `*_test.go`；Android 4 个单测 + 3 个仪器测试 |
| CI | `.github/workflows/ci.yml`：`go-windows` / `go-race` / `android-emulator` |
| 已知缺口 | 无 release 签名；完整多机型 / 系统版本矩阵未覆盖；`linnas-data` 备份不含媒体 / 保险箱文件 |

## 2. Backlog 总览

| ID | 优先级 | 事项 | 工作量 | 状态 |
|---|---|---|---|---|
| BL-001 | P0 | Android 真机端到端验收（M10） | M | 已完成（单机基本回归） |
| BL-002 | P0 | release 签名与构建加固 | M | 已完成 |
| BL-003 | P0 | CI 发布自动化（tag → Release） | S–M | 已完成 |
| BL-010 | P1 | 对话空间 MVP（个人设备收件箱） | L–XL | 已完成（`server/space.go`） |
| BL-011 | P1 | ZIP 预览与安全解压 | M–L | 已完成（`server/zip_extract.go`） |
| BL-012 | P1 | 上传收集箱 | M | 已完成（`server/inbox.go`） |
| BL-013 | P1 | 跨设备播放进度 | S | 已完成 |
| BL-014 | P1 | 内容搜索与自动整理 | L | 已完成（批次 3、批次 4 均交付） |
| BL-015 | P1 | 存储空间分析增强 | M | 已完成（M15 批次 1/2） |
| BL-016 | P1 | 自动化异地备份 | M–L | 已完成（`server/backup.go` + `backup_restore.go`） |
| BL-017 | P1 | 分享能力增强 | S–M | 已完成 |
| BL-018 | P2 | 通知与首次启动向导 | M | 已完成（`server/alerts.go` + `notifications.go` 通知；`OnboardingActivity.kt` 双端首启向导） |
| BL-020 | P2 | 测试补齐 | M | 已完成（2026-12-15 剩余三项补齐） |
| BL-021 | P2 | 可观测性与日志 | M | 部分完成（请求 ID / 结构化日志 / 健康检查细分已有；审计日志轮转 2026-12-09 完成） |
| BL-022 | P2 | 性能与容量 | M | 已完成（容量基线 benchmark + WAL/分页回归） |
| BL-023 | P2 | 安全加固 | M | 已完成（CSP / IP 限速 / 令牌恒定比较 / 锁定持久化复核） |
| BL-024 | P2 | 国际化与无障碍 | M | 待办 |
| BL-025 | P2 | 发布工程（版本 / CHANGELOG 自动化） | S | 已完成 |

## 3. P0 — 发布门槛

### BL-001 Android 真机端到端验收（M10）

- **目标**：用真实设备 + 真实服务端证明可发布。
- **最小可交付**：按 [ANDROID_TESTING.md](../ANDROID_TESTING.md) 在 Android 7（API 24）/ 14（API 34）+ 小屏或低内存设备各一台执行并留记录。
- **验收标准**：
  - 离线下载：大文件暂停 / 恢复、切网恢复、服务端返回 200 时不追加、取消后临时文件清理、失败重试。
  - 播放器：MP4 与需转码格式、拖动 / 续播、字幕、播放列表连播、耳机拔出 / 音频焦点、画中画、错误重试。
  - 主题与无障碍：6 套主题对比度、切换后导航页保持、字体 200%、TalkBack 焦点与描述。
  - 真实服务端：配对登录、上传 / 下载、只读账号限制、离线缓存播放、断点续传。
- **涉及**：`android/`（验证为主）、`ANDROID_TESTING.md`、`docs/DEVELOPMENT_STATUS.md`。
- **依赖**：无。
- **产出**：验收记录（设备型号 / 系统 / 服务端版本 / 结果 / 日志）。
- **进展（2026-11-26）**：用户在 realme GT7 Pro（Android 16）完成基本回归，未发现阻断问题（单设备，服务端 1.7.0）；完整 Android 7 / 14 多机型矩阵与只读账号场景列为可选补测。

### BL-002 release 签名与构建加固

- **现状**：✅ 已完成（2026-11-27）。`android/app/build.gradle.kts` 新增 `signingConfigs.release`（环境变量 `LINNAS_KEYSTORE_FILE` / `LINNAS_KEYSTORE_PASSWORD` / `LINNAS_KEY_ALIAS` / `LINNAS_KEY_PASSWORD`，或 `android/keystore.properties`）；`buildTypes.release` 开 `isMinifyEnabled = true`（`isShrinkResources = false`）并引用新建的 `android/app/proguard-rules.pro`；未配置密钥时回退 debug 签名，仅供本地验证。
- **最小可交付**：已交付——`assembleRelease` 可产出 R8 混淆包（release APK 约 4.85 MB，debug 约 11.1 MB）。
- **验收标准**：release 包可安装登录；混淆后播放器 / 反射 / 序列化无崩溃；构建可重复；密钥不入库。（本地 `:app:assembleRelease` 与 `:app:testDebugUnitTest` 已通过；真机安装登录待发布前复核）
- **涉及**：`android/app/build.gradle.kts`、`android/app/proguard-rules.pro`、`.gitignore`、CI。
- **依赖**：可与 BL-001 并行。
- **进展**：`.gitignore` 增加 `android/keystore.properties`、`*.jks`、`*.keystore`；`RELEASING.md` 补充签名变量与本地构建命令。

### BL-003 CI 发布自动化

- **最小可交付**：✅ 已交付（2026-11-27）。新增 `.github/workflows/release.yml`：推送 `v*` 标签（或手动 dispatch）→ 读取双端版本 → `go test` / `go vet` + 服务端 exe → Android 单测 + `assembleRelease` → 生成 `.sha256` → 创建 GitHub Release；缺 `LINNAS_KEYSTORE_BASE64` 等 Secrets 时直接失败，避免发出未签名包。
- **验收标准**：打 tag 后 Release 自动出现两个组件产物与校验和；失败不产出半成品。（工作流已就位，待首次打 tag 实测）
- **涉及**：`.github/workflows/release.yml`、`scripts/release.ps1`。
- **依赖**：BL-002（已完成）。

## 4. P1 — 高价值功能

### BL-010 对话空间 MVP（个人设备收件箱）

- **现状**：✅ 已完成。`server/space.go`：消息/附件元数据存 `DataDir/space.db`、附件文件存 `DataDir/space/files/`（与可重建的 index.db 分离）；`/api/space/messages`（游标分页 + after/before 翻历史）、`/api/space/send`、`/api/space/share`、`/api/space/status`、`/api/space/read`、`/api/space/cleanup`、`/api/space/attachment(s)`、`/api/space/upload/init`。文字+附件、引用回复快照、离线 `client_id` 幂等补齐、账号隔离（复用 playbackUserKey）、附件配额/单文件上限/保留清理（cleanupOrphans）。单测见 `server/space_test.go`。
- **目标**：同一账号的 Web 与 Android 互发文字 / 文件，离线不丢。
- **最小可交付**：
  - 服务端：会话空间表（`spaces` / `messages` / `attachments` 或等价）、`GET/POST /api/chat/messages`（游标分页）、附件上传复用分块上传、附件与消息关联、权限校验在服务端。
  - Web：对话视图 + 发送文字 / 文件 + 历史分页 + 未读 / 失败态。
  - Android：对话页 + 发送文字 / 文件 + 前后台同步。
  - 同步：先轮询（简单可靠）或 SSE；断线后按游标补齐。
- **验收标准**：Web ↔ Android 同账号互发文字与文件；历史一致；大文件中断后续传；对方离线重连后能收到；越权访问被拒。
- **非目标**：群组、端到端加密、公开链接。
- **涉及**：`server/chat*.go`、`server/api.go`、Web UI、`android` 新页面、`PLAN.md`。
- **依赖**：无（复用现有鉴权 / 分块上传）。
- **风险**：附件配额 / 保留 / 清理策略需先定，避免无限增长。

### BL-011 ZIP 预览与安全解压

- **现状**：✅ 已完成。`server/zip_extract.go`（ZIP/TAR/TAR.GZ/TGZ/GZ，统一遍历见 `archive.go`）：`GET /api/zip/list`（只读逐级列目录，带 unsafe/symlink/encrypted/unsupported 标记）、`POST /api/zip/extract`（选择性解压到库内目录，后台任务）、`GET /api/zip/extract/status`、`POST /api/zip/extract/cancel`。安全边界：拒绝绝对路径/盘符/`..`/Windows 非法字符/设备名（CON/NUL/COM1…）、拒绝符号链接与设备文件、限制条目数/总大小(20GiB)/单条目压缩比(炸弹)、每文件先写 `.part` 成功才改名、失败/取消清理 `.part`。单测见 `server/zip_extract_test.go`。
- **最小可交付**：`GET /api/archive/list?vpath=` 只读列目录；`POST /api/archive/extract` 选择性解压到指定目录；拒绝 `../`、绝对路径、越界符号链接；限制条目数 / 解压总大小 / 压缩比；同名策略；大任务后台 + 进度 / 取消。
- **验收标准**：恶意 zip（穿越 / 炸弹 / 符号链接）被拒；正常 zip 可选文件解压正确；超大任务不阻塞服务。
- **涉及**：`server/zip.go` 或新 `archive.go`、Web UI、Android 文件菜单。
- **依赖**：无。
- **风险**：压缩炸弹阈值需可配置；解压目标必须在库内。

### BL-012 上传收集箱

- **现状**：✅ 已完成。`server/inbox.go`：管理员创建收集箱（`POST /api/inbox`）生成令牌与公开上传页（`handleInboxPublicInfo` / `handleInboxUpload` / `handleInboxPage`），访客仅能上传不可浏览下载；支持有效期 / 单文件大小 / 扩展名白名单（`TestInboxExtAllowedAndSafeName`）、写入隔离暂存目录、过期清理（`purgeExpired`）、管理员审核后归档到正式库（`handleInboxArchive`）或丢弃（`handleInboxDiscard`）。单测见 `server/inbox_test.go`。
- **最小可交付**：独立上传页 / 令牌（仅上传、不可浏览下载）、有效期 / 单文件大小 / 类型限制、写入隔离目录、管理员审核后移动到正式库。
- **验收标准**：匿名 / 授权访客只能上传；过期令牌失效；超限 / 超类型被拒；审核移动后进入正常库。
- **涉及**：`server/` 新 handler + 页面、`docs/`。
- **依赖**：建议与 BL-023（限速 / 防滥用）并行。

### BL-013 跨设备播放进度

- **现状**：✅ 已完成（2026-11-27）。`server/playback.go` 按账号保存到 `DataDir/playback.json`（原子写、每账号上限 1000 条、进度 <3s 或距结尾 <3s 自动删除）；`GET /api/playback?vpath=`、`POST /api/playback`、`GET /api/playback/recent`，任何登录角色（含 viewer）可读写自己的进度。
- **最小可交付**：Web 播放器在 `openPreviewSrc` 中读取远端/本地较新位置，播放中每 10s 回写、暂停/关闭时强制回写；Android `LinNasClient.getPlayback/putPlayback` + `PlayerActivity` 启动恢复、每 15s / 暂停 / 结束同步。
- **验收标准**：A 端看到一半，B 端打开从该位置继续；按账号隔离；离线不丢本地进度。（单元测试覆盖账号隔离、持久化、边界删除；Android 单测与构建通过；跨设备真机待复核）
- **涉及**：`server/playback.go`、`server/api.go`、`server/ui/dist/app.js`、`LinNasClient.kt`、`PlayerActivity.kt`。
- **依赖**：无。

### BL-014 内容搜索与自动整理

- **现状**：已全部交付并部署（2026-11-26 / 2026-11-27）。内容搜索见 `server/content.go`（txt/md/log/csv/json/xml/html/htm/srt/ass/vtt 直读 + docx/xlsx/pptx 抽取，PDF 未索引）；自动整理见 `server/organize.go`（规则 CRUD / 只读预览 / 单飞执行 journal / 撤销 / 作业记录，全部 admin only、不删除文件）。
- **最小可交付**：~~先支持 `txt / md / pdf / docx` 等少量类型的正文提取入索引~~（已支持文本类 + Office，PDF 留 v2）；~~自动整理：规则（类型 / 扩展名 / 来源 / 日期）先预览 + 执行记录 + 撤销~~（已交付）。
- **验收标准**：正文关键词可搜到；排除目录不索引；规则执行可预览 / 撤销，不自动删除覆盖。（已满足）
- **涉及**：`server/content.go`、`server/organize.go`、`server/index.go`、`server/ui/dist/`。
- **依赖**：BL-022（性能）。
- **风险**：文档解析依赖体积 / 许可证；FTS5 可用性需先验证。

### BL-015 存储空间分析增强

- **现状**：概览 / 大文件 Top N / 重复候选已随 v1.7.0 上线；**增长趋势、校验巡检、磁盘健康与空间告警已随 M15（批次 1/2）交付并部署**（`server/{trend,patrol,disk_health,alerts}.go` 及单测）。
- **最小可交付**：容量趋势（定期快照）、校验巡检（抽样 SHA-256 变化告警）、磁盘健康 / 空间阈值告警（按 Windows 能力）——均已交付。
- **验收标准**：趋势图可见；巡检异常提示；阈值告警可配置；不影响主服务。（已满足）
- **涉及**：`server/{trend,patrol,disk_health,alerts}.go`、`housekeeping.go`、Web UI。
- **依赖**：无。

### BL-016 自动化异地备份

- **现状**：✅ 已完成。`server/backup.go` + `server/backup_restore.go`：应用内定时异地备份（`BackupEnabled` / `BackupIntervalHours` / `BackupTarget` / `BackupKeep` / `BackupPassword`），加密 `.lnbak` 归档格式（`LNBK` 头 + PBKDF2-SHA256 120k 迭代 + AES-GCM 1MiB 分块），后台调度（`startBackupScheduler` 每 5min 检查、失败 30min 退避、单飞状态），数据库一致快照（index.db / space.db WAL checkpoint），保留策略裁剪，失败告警接入 notifications，恢复演练（`-restore-backup <归档> [-restore-dest] [-restore-password]` 命令 + `/api/system/backup/verify` 在线校验 + `/api/system/backup/status|run`）。单测见 `server/backup_test.go`（加密往返 / 运行裁剪 / 恢复提取 / 目标拒绝 / 告警）。
- **最小可交付**：在 `scripts/backup-data.ps1` 基础上做定时 / 增量 / 加密（如 age/gpg 或应用层 AES）、保留策略、失败告警、恢复演练脚本。
- **验收标准**：定时任务成功 / 失败可观测；备份可校验并成功恢复；保留「成功 ≠ 可恢复」的演练记录。
- **涉及**：`scripts/`、`server` 配置、`docs/DATA_BACKUP.md`。
- **依赖**：BL-021。

### BL-017 分享能力增强

- **现状**：✅ 已完成（2026-11-27）。`server/security.go`：`Share` 新增 `MaxDownloads`（0 = 不限）/`OneTime`/`Disabled`/`DisabledReason` 与访问统计字段（`Downloads`/`LastDownloadAt`/`Visits`/`LastVisitAt`/`LastVisitIP`）；`shareStore` 新增 `GetState`（ok/missing/expired/disabled）、`RecordVisit(id, ip)`、`ConsumeDownload(id)`（返回是否允许与剩余次数，-1 = 不限；单次链接或达到上限后自动失效）。
- **最小可交付**：
  - 下载次数上限：创建分享可设 `maxDownloads`；`dl=1` 下载前先 `ConsumeDownload`，耗尽后链接失效（raw/info 返回 403 + 原因）；`X-Downloads-Remaining` 响应头。
  - 单次链接：`oneTime` 创建参数；下载 1 次即失效（DisabledReason「单次链接已使用」）。
  - 批量撤销：`DELETE /api/shares?ids=a,b,c`（权限沿用：admin 或创建者本人，返回 `{ok, deleted, denied}`）。
  - 访问统计：`RecordVisit` 在密码校验通过后记录（含 IP）；`List()` 返回 `downloads/remaining/visits/lastVisitAt/lastVisitIp`；Web 管理端行内展示统计 + 勾选批量撤销；分享页显示剩余次数。
- **验收标准**：达到次数后失效（端到端实测：2 次下载后第 3 次 403）；批量撤销即时生效；统计可查（隔离实例实测通过，见 server/share_enhance_test.go 7 个单测）。
- **涉及**：`server/security.go`（shareStore）、`server/share_enhance_test.go`、Web UI（`#dlg-share` / `#view-shares` / sharePageHTML）。
- **依赖**：无。
- **说明**：工作量 `S–M`，适合与 BL-013 同批做。

## 5. P2 — 工程质量

### BL-020 测试补齐

- **现状**：Go 27 个测试文件；Android 4 个单测 + 3 个仪器测试。已补 `server/authorize_test.go`（admin/user/viewer × 约 45 条路由的授权矩阵）。
- **最小可交付**（按风险排序）：
  - Go：~~`authorize` 角色矩阵（admin/user/viewer × 读写接口）~~（已完成）、上传异常 / 回滚 / 同名冲突、WebDAV 边界（Range、只读、越权）、Zip 路径穿越、索引对账并发。
  - Android：传输中心暂停 / 续传 / 取消、生物识别降级路径、版本检查 404 / 降级、筛选组合。
- **进度**：2026-12-09 本轮补 5 个用例（WebDAV Range、上传取消清理 / 会话隔离、Android 筛选组合 / 暂停与清理状态），均单独提交且定向测试通过；未完成项：索引对账并发、生物识别降级、版本检查 404 / 降级。
- **验收标准**：新增用例在 CI 稳定通过；关键路径无回归。
- **涉及**：`server/*_test.go`、`android/app/src/test|androidTest`。

### BL-021 可观测性与日志

- **最小可交付**：请求 ID、结构化日志（级别 / 耗时 / 状态）、健康检查细分（磁盘 / ffmpeg / 索引 / 队列）、审计日志轮转（现上限 5000）。
- **验收标准**：一次请求可串起来；异常可定位；日志不泄敏。
- **涉及**：`server/api.go`、`main.go`、`security.go`、`scripts/linnas-state.psm1`。
- **进度**：请求 ID + 结构化访问日志（api.go）、`/api/health` 细分（磁盘/ffmpeg/索引/队列）已交付；**审计日志轮转已交付**（2026-12-09：`security_audit.go` 按 20MiB 轮转保留 3 份，重启按旧→新读回，`audit_rotation_test.go`；备份清单 v3 纳入 audit.log.1/.2/.3）。剩余：日志告警接入。

### BL-022 性能与容量

- **进度**：2026-12-15 完成容量基线：新增 `server/capacity_baseline_test.go`，`LINNAS_CAPACITY_FILES` 可配置规模（默认 5000，验收建议 245000），`BenchmarkCapacityScanLib` / `BenchmarkCapacityReconcileLib` 输出 files/s；`TestCapacityBaselineCheckpointAndPaging` 验证 WAL checkpoint 可截断、搜索分页上限与长尾耗时。实测 5600X / 5000 文件：Scan 9147 files/s、Reconcile 55425 files/s。缩略图/转码缓存淘汰此前已有 30 天清理与上限策略。
- **验收标准**：24.5 万文件场景有基线数据；无长尾卡顿；缓存上限生效。
- **涉及**：`server/index.go`、`media.go`、`transcode.go`。

### BL-023 安全加固

- **进度**：2026-12-15 完成：CSP 响应头（`api.go` + 断言）、公开认证接口按 IP 限速（`auth_ratelimit.go`）、配置令牌恒定时间比较（`security_token_test.go`）、登录锁定 429/审计/重启持久化测试；govulncheck 已在 CI。
- **验收标准**：无已知高危依赖；暴力 / 滥用有速率限制；锁定重启后仍生效（如需要）。
- **涉及**：`server/security.go`、`go.mod`、Web UI。

### BL-024 国际化与无障碍

- **最小可交付**：Android `strings.xml` 抽取、Web 文案集中；TalkBack / 键盘焦点主流程；对比度检查纳入 CI（已有 `ThemeContrastTest` 基础）。
- **验收标准**：主流程可读屏操作；文案可替换；对比度达标。
- **涉及**：`android/app/src/main/res/values/`、Web UI、CI。

### BL-025 发布工程

- **最小可交付**：✅ 已交付（2026-12-09）。① `scripts/bump-version.ps1` 默认 dry-run，校验版本号 / `versionCode` 单调性与工作区干净，整批命中校验后同步 `server/config.go`、`android/app/build.gradle.kts`、`README.md`、`PLAN.md`、`RELEASING.md`、`AGENTS.md`、`docs/DEVELOPMENT_STATUS.md` 的当前版本声明；② `scripts/changelog-draft.ps1` 默认从最近 tag 到 HEAD 读取 `git log`，按改动路径推断服务端 / 客户端 / 双端 / 工具文档，输出 Markdown 草稿（终端或 `-OutFile`），不自动改 `CHANGELOG.md`；两份脚本各有自测覆盖。配套用法写入 `RELEASING.md`。
- **验收标准**：一条命令产出待发布版本与变更草稿；不误改版本。
- **涉及**：`scripts/`、`CHANGELOG.md`。

## 6. 建议排期（粗略，非承诺）

| 阶段 | 内容 | 建议周期 |
|---|---|---|
| Sprint 1 | BL-001 真机验收（已完成）、BL-002 release 签名、BL-003 CI 发布 | 1 周 |
| Sprint 2 | BL-013 跨设备进度、BL-017 分享增强、BL-020 部分测试 | 1 周 |
| Sprint 3–4 | BL-010 对话空间 MVP（已完成） | 2 周 |
| Sprint 5 | BL-011 ZIP 预览 / 解压（已完成）、BL-015 存储分析增强（已完成） | 1–2 周 |
| Sprint 6 | BL-012 上传收集箱（已完成）、BL-016 异地备份（已完成）、BL-021 / BL-023 | 1–2 周 |
| 持续 | BL-014 内容搜索（已完成）、BL-018 通知 / 向导、BL-022 / BL-024 / BL-025 | 按需 |

## 7. 暂不做 / 明确排除

- 端到端加密、群组聊天 / 完整 IM、公开社交能力（见 [FEATURE_ROADMAP.md](FEATURE_ROADMAP.md) 的非目标）。
- iOS 客户端、第三方云盘双向同步。
- 未经审查的外部命令行工具依赖（解压 / 转码等优先标准库或已审计库）。

## 8. 依赖与风险汇总

- 压缩炸弹 / 路径穿越阈值需可配置，默认保守。
- 文档正文索引依赖解析库体积与许可证；FTS5 可用性需先验证。
- 对话空间需先定附件配额 / 保留 / 清理策略，避免无限增长。
- 发布签名密钥必须走 CI secret，不能入库。
- 所有破坏性操作（重复文件清理、解压覆盖）必须人工确认 + 可回滚（回收站）。

## 9. 变更记录

- 2026-11-27：BL-017 分享增强完成（下载次数上限 / 单次链接 / 批量撤销 / 访问统计），BL-013 跨设备播放进度完成；服务端升至 1.8.5，基线同步 Android 1.8.12（vc21）。
- 2026-11-27：同步基线到服务端 1.8.4 / Android 1.8.11（vc20）；BL-015 标记为已完成（M15 批次 1/2）；测试数字更新为 Go 26 / Android 4+3；BL-020/022/023/025 标注「部分完成」；其余待办保持不变。
- 2026-11-26：初版，基于 v1.7.0 / v1.8.0 基线与 [FEATURE_ROADMAP.md](FEATURE_ROADMAP.md) 整理。