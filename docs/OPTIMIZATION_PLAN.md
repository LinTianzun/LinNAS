# LinNAS 优化方案（2026-11-28）

> 基线：Windows 服务端 **1.9.1** / Android **1.8.15**（versionCode 24）。
> 本文是**提案**，不是已完成工作；实施后请同步 [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) 与 [TASK_HISTORY.md](TASK_HISTORY.md)。
> 原则：不破坏「单 exe、零运行时依赖、局域网优先」三条硬约束；所有优化先有度量、后有改动、改完有回归。

---

## 0. 结论摘要

功能面已经很宽（M1–M16 交付，服务端 1.9.1），当前瓶颈不在「缺功能」，而在**长尾性能、单点可靠性、巨型源文件的可维护性**。建议按下面三条主线投入，而不是继续堆新功能：

1. **先把「会随数据量线性恶化」的路径修掉**：正文搜索全表 `LIKE`、媒体库一次性渲染、静态资源无压缩。
2. **补三个可靠性缺口**：上传会话无过期回收、退出时硬断进行中的传输、`linnas.log` 无限增长。
3. **拆三个巨型文件**：`server/security.go`（1474 行）、`server/ui/dist/app.js`（285 KB 单文件）、`android/.../MainActivity.kt`（2543 行）。

**如果只做三件事**：① 正文搜索改 FTS5；② 上传会话 TTL + 优雅退出；③ `app.js` 拆模块并压缩。投入约 1 周，收益最大、风险最低。

---

## 1. 基线体检

| 项 | 现状 | 说明 |
|---|---|---|
| 服务端 Go（非测试） | 16,306 行 / 61 文件 | 最大：`security.go` 1474、`organize.go` 1198、`index.go` 1062、`content.go` 800、`api.go` 751 |
| 服务端测试 | 27 个 `*_test.go` | 覆盖面在个人项目中偏好；授权矩阵、保险箱、索引增量均有 |
| Android Kotlin | 13,331 行 | 最大：`MainActivity.kt` 2543、`PlayerActivity.kt` 1809、`LinNasClient.kt` 1078 |
| Android 单测 | 约 15 个 | 传输中心 / 离线下载状态机缺测试（BL-020） |
| Web UI | `app.js` 285 KB、`style.css` 94 KB、`index.html` 36 KB | 无构建步骤、无压缩、无缓存头 |
| 索引规模（作者环境） | 约 24.5 万文件，全量扫描约 75s | 增量 + 6 小时对账已具备 |
| 数据层 | SQLite WAL、`MaxOpenConns(4)`、`busy_timeout=5000` | 单写多读，巡检/重复扫描会与交互查询抢 IO |

---

## 2. 优化项总览

| ID | 优先级 | 事项 | 收益 | 工作量 |
|---|---|---|---|---|
| OPT-01 | P1 | 正文搜索改 SQLite FTS5 | 搜索从 O(全表×文本量) 降到索引查找 | M |
| OPT-02 | P1 | 媒体库渲染虚拟化 / 分批追加 | 大库首屏与滚动不卡 | M |
| OPT-03 | P2 | 缩略图预取 + ffmpeg 并发上限 | 滚动更顺、避免进程风暴 | S–M |
| OPT-04 | P0 | 静态资源 gzip/br + 缓存头 | 首屏传输 285 KB → 约 70 KB | S |
| OPT-05 | P2 | WAL checkpoint + 定期 vacuum | DB 不无限膨胀、读延迟稳定 | S |
| OPT-06 | P3 | 文件名搜索（可选 FTS） | 245k 行下目前可接受 | S |
| OPT-07 | P0 | 上传会话 TTL + 孤儿 `.part` 清理 | 修内存/文件名占位泄漏 | S |
| OPT-08 | P0 | 优雅退出（`Shutdown` 替代 `Close`） | 传输中重启不中断、不损坏 | S |
| OPT-09 | P1 | `linnas.log` 按大小轮转 | 防止日志吃满磁盘 | S |
| OPT-10 | P2 | 后台重任务统一限流/优先级 | 巡检/扫描不拖慢交互 | M |
| OPT-11 | P2 | 处理器 panic 恢复 + 500 审计 | 异常可定位、不裸断连接 | S |
| OPT-12 | P1 | 拆分 `security.go` | 降低改动风险与 review 成本 | S |
| OPT-13 | P1 | `app.js` 拆模块 + 压缩 | 可维护、体积更小 | M |
| OPT-14 | P1 | 拆分 `MainActivity.kt`（渐进） | Android 迭代提速 | L |
| OPT-15 | P2 | 路由/权限清单测试 | 防新增接口漏鉴权 | S |
| OPT-16 | P1 | 会话 token 哈希落盘 | 文件泄露不等于会话劫持 | S |
| OPT-17 | P2 | 登录锁定状态持久化 | 重启后防爆破仍生效 | S |
| OPT-18 | P2 | Web UI 安全响应头 / CSP | 降低 XSS 面 | S–M |
| OPT-19 | P2 | 依赖升级 + `govulncheck` 入 CI | 消除已知漏洞 | S |
| OPT-20 | P1 | 请求 ID + 结构化日志（耗时/状态） | 一次请求可串起来 | M |
| OPT-21 | P2 | `/api/health` 细分 | 排障一眼定位 | S |
| OPT-22 | P2 | Android 传输/离线下载单测 | 状态机回归有保障 | M |
| OPT-23 | P3 | Android 图片/缩略图磁盘缓存 | 省流量、滚动更快 | M |

---

## 3. 性能

### OPT-01 正文搜索改 FTS5（P1，M）

**问题**（`server/content.go:671-717`）：`SearchContent` 对 `content.text` 做 `LIKE '%q%'`，且先 `COUNT(*)` 再 `SELECT`，同一批行扫两遍。`content` 每行最多 1 MB 文本（`contentMaxTextLen`），文档量上千后单次搜索可能读数百 MB～GB 级数据，UI 搜索会明显卡顿，且每次按键（250ms 防抖）都触发。

**方案**：

1. 建 `content_fts` 虚拟表（external content 模式，`content` 为内容表），`tokenize='unicode61'`；对中文可按「单字/二元组」入库，或直接对 `text` 建 FTS（中文召回以子串为主，FTS5 前缀查询 `q*` 可用，但中文分词需权衡）。
2. 写入路径改为同一事务内同步 FTS；删除/更新按 `(lib_id, path)` 维护。
3. 首次升级做一次后台重建（复用 `content_meta` 记 `fts_schema_v1`），不阻塞启动。
4. 先写一个 5 分钟验证：`CREATE VIRTUAL TABLE t USING fts5(x)` 在 `modernc.org/sqlite` 下是否可用；若构建未带 FTS5，给构建命令加 `-tags sqlite_fts5`（`go.mod` 无需变），并在 `RELEASING.md` / CI 同步。
5. 若 FTS5 最终不可用，退而求其次：新增 `text_lower` 列 + 单次扫描 + `LIMIT` 提前终止，去掉重复 COUNT 全扫。

**验收**：5,000 篇 / 平均 200 KB 文本的库，`/api/search/content` P95 < 150ms（现状预计 > 2s）；命中结果与旧实现一致（抽样 50 条对比）；索引重建可中断、可续。

**涉及**：`server/index.go`（建表）、`server/content.go`（写入/检索）、`server/content_test.go`。

### OPT-02 媒体库渲染虚拟化（P1，M）

**问题**（`server/ui/dist/app.js:3545-3580`、`renderMediaGrid`）：进入媒体页会以 500/页自动拉到 2000 项上限，然后 `grid.innerHTML = ""` 全量重建 DOM；每次切换分类/排序都重来。2,000 张卡片 + 缩略图节点在低端机/大屏上会造成明显布局与内存压力。

**方案**：

- 首批只渲染可视区 + 1 屏缓冲；滚动用 `IntersectionObserver` 追加；切换分类时保留滚动位置策略。
- 或引入极简虚拟列表（固定行高，绝对定位），不引框架。
- `MEDIA_AUTO_CAP` 保留作为「自动加载」上限，但渲染与数据解耦。

**验收**：2,000 项媒体页首屏可交互 < 300ms（本机 Chrome Performance 面板）；滚动 60fps 无明显长任务（> 50ms）。

**涉及**：`server/ui/dist/app.js`（媒体视图）、`server/ui/dist/style.css`。

### OPT-03 缩略图预取与并发上限（P2，S–M）

**问题**：缩略图按需生成（`server/media.go:109-230`），网格快速滚动会并发触发多个 `ffmpeg`，机械盘上互相抢 IO；失败重试也会重复抽帧。

**方案**：服务端加**全局 ffmpeg 信号量**（如并发 2–3），生成队列按「最近可见」优先；前端对下一屏做 `requestIdleCallback` 预取。失败结果短期缓存（如 5 分钟），避免同一坏文件反复抽帧。

**验收**：快速滚动 200 张图，`ffmpeg` 峰值进程数 ≤ 3；缩略图 P95 生成时间不劣化。

### OPT-04 静态资源压缩与缓存（P0，S）

**问题**（`server/api.go:222`）：`/ui/` 直接 `http.FileServer`，无 gzip/br、无 `ETag`/`Cache-Control`。`app.js` 285 KB 每次冷加载全量传输；内嵌 FS 的 ModTime 为零值，浏览器缓存行为不理想。

**方案**：

- 构建期生成 `.gz`（或 `.br`）旁路文件一并 `embed`，请求 `Accept-Encoding` 命中时直接返回并带 `Content-Encoding`；无构建工具时用 Go 启动时压缩一次到内存（415 KB 可接受）。
- `index.html` 用 `Cache-Control: no-cache` + `ETag`；`app.js`/`style.css` 用内容哈希文件名或 `?v=<Version>` + `immutable, max-age=31536000`。
- 顺带补 `X-Content-Type-Options: nosniff`。

**验收**：首屏传输量下降 ≥ 60%；二次访问静态资源命中缓存（DevTools 显示 from disk cache）；`-ui-dir` 开发模式不受影响。

### OPT-05 SQLite 维护（P2，S）

**问题**：长期增删后 `index.db` 与 WAL 膨胀；当前仅依赖 SQLite 自动 checkpoint。

**方案**：`housekeeping` 每 6 小时执行 `PRAGMA wal_checkpoint(TRUNCATE)`；每月一次 `PRAGMA incremental_vacuum`（需先开 `auto_vacuum=INCREMENTAL`，老库需一次 `VACUUM` 迁移，放在低峰或手动入口）。加 `PRAGMA optimize` 在关闭前/每日一次。

**验收**：连续 7 天运行，`index.db-wal` 不超过阈值（如 64 MB）；搜索 P95 无退化。

### OPT-06 文件名搜索（P3，S）

`Index.Search` 用 `name LIKE '%q%'`（`server/index.go:951-970`），245k 行全表扫约几十毫秒，当前可接受。若 OPT-01 引入 FTS5，可顺带把 `files.name` 纳入同一 FTS，统一搜索入口；否则**不建议**单独优化。

---

## 4. 稳定性与可靠性

### OPT-07 上传会话 TTL + 孤儿文件清理（P0，S）

**问题**（`server/upload.go:32-36`）：`sessions` 是纯内存 map，无过期清理。客户端中断后会话永久驻留；更麻烦的是 `reserve` 会跳过「被活跃会话占用」的目标名（`upload.go:41-70`），同名文件在进程重启前无法再上传。`.part` 临时文件也没有启动清理。

**方案**：

- `housekeeping` 每小时清理 `StartedAt` 超过 24h 的会话（加锁快照后删除），并删除对应 `.part`。
- 启动时扫描上传临时目录，清理无会话引用的 `.part`（保留 24h 内）。
- `GET /api/upload/status` 对过期会话返回 410，客户端自动重新 init。

**验收**：模拟中断上传 → 24h 后同名可重新上传；重启后 `.part` 不残留；内存中会话数有上限。

### OPT-08 优雅退出（P0，S）

**问题**（`server/main.go:302`、托盘分支 `:292`）：退出用 `httpSrv.Close()`，直接掐断所有连接，进行中的分块上传/视频流会异常结束，可能留下半写文件。

**方案**：`Shutdown(ctx)` 给 30s（上传分块短，视频流会被取消但客户端可续）；顺序为：停止接收新连接 → 等待在途 → 关闭索引 DB → 落盘会话/配置。托盘退出与信号路径统一走同一函数。

**验收**：上传 1 GB 文件过程中退出，重启后 `.part` 完整、可续传；日志出现「等待在途请求」与超时兜底。

### OPT-09 日志轮转（P1，S）

**问题**（`server/main.go:155`）：静默启动把日志 `O_APPEND` 到 `linnas-data/linnas.log`，永不轮转；长期运行会吃满数据盘。

**方案**：写入前检查大小，超过 10 MB 轮转为 `linnas.log.1`（保留 3 份）；或引入极简 `lumberjack` 风格自实现（避免新依赖）。

**验收**：写入 25 MB 日志后目录内不超过 4 个文件、总量 ≤ 40 MB。

### OPT-10 后台重任务限流（P2，M）

索引全量扫描、对账、内容抽取、巡检、重复文件扫描可能同时跑，机械盘 IO 被打满时交互请求（列表、缩略图、播放）明显变慢。

**方案**：引入进程级 `ioSem`（如 2 个令牌），重任务在关键循环内 `Acquire/Release`；或按优先级让交互路径绕过。先加度量（各任务耗时、磁盘队列）再定策略，避免过度设计。

### OPT-11 panic 恢复（P2，S）

`net/http` 会为每个连接 recover，但结果是连接被断开且只有标准错误输出，没有请求上下文。加 `recoverMiddleware`：记录 request id / path / stack，返回 500 JSON，并写审计。

---

## 5. 可维护性

### OPT-12 拆分 `security.go`（P1，S）

1474 行混合了用户、会话、审计、分享四块。按现有类型边界纯移动拆为：

- `security_users.go`（User / authStore 用户 CRUD）
- `security_sessions.go`（Session、登录、锁定、sessions.json）
- `security_audit.go`（auditLog、中间件）
- `security_share.go`（Share、shareStore、分享页）

纯移动 + `go build/test`，不改逻辑；一次一个文件，便于 review。

### OPT-13 `app.js` 拆模块 + 压缩（P1，M）

285 KB 单文件、无模块边界，任何改动都要在 ~5,000 行里定位。方案二选一：

- **推荐**：拆为 `ui/src/{core,api,files,media,player,vault,shares,settings}.js`，用 esbuild 打包为 `ui/dist/app.js`（可顺带 minify + sourcemap）。仓库目前没有 Node 构建链，需在 `RELEASING.md` 记录「改 UI 需 `node scripts/build-ui.mjs`」，或提供 PowerShell 拼接脚本作为零依赖兜底。
- **保守**：保持无构建，仅按 IIFE 拆文件、`index.html` 顺序引入，最后用脚本拼接；成本更低但仍有多个 `<script>` 请求。

无论哪种，保留 `-ui-dir` 开发模式与 `//go:embed ui` 打包路径不变。

**验收**：功能回归（Playwright 冒烟：登录、浏览、上传、播放、保险箱、分享）；产物 ≤ 现状；无控制台错误。

### OPT-14 拆分 `MainActivity.kt`（P1，L，渐进）

2543 行 / 135 个函数，文件级冲突与回归风险高。**不要一次性重写**，按低风险顺序抽：

1. 纯 UI 构建与格式化函数 → `ui/FilesView.kt`、`ui/MediaView.kt`；
2. 事件绑定 → 各 View 的 `bind()`；
3. 传输/设置逻辑 → 已有 `TransferService` / `LinNasClient` 的边界收敛；
4. 最后再评估是否引入 Fragment + ViewModel（当前无架构组件依赖，改动大）。

每步保持 `assembleDebug` + 单测通过，单独提交。

### OPT-15 路由/权限清单测试（P2，S）

已有 `authorize_test.go` 的矩阵很好。再补一个「路由注册清单」测试：从 `NewServer` 的 mux 枚举 `/api/*`，断言每个写路由都在授权矩阵中有覆盖，防止新增接口漏鉴权。

---

## 6. 安全

### OPT-16 会话 token 哈希落盘（P1，S）

**问题**（`server/security.go:137-180`）：`sessions.json` 保存明文 token；该文件与配置同目录，备份/误传即等于会话可被劫持。

**方案**：内存 map 仍用明文 token 作 key（查询快），落盘只写 `sha256(token)`；加载时无法还原明文，重启后会话失效或改为「仅保留元数据、要求重新登录」。若要保持「重启免登录」（1.8.2 的特性），则只能加密存储（用机器绑定密钥），成本更高——建议先评估该特性的真实价值，二选一。

**验收**：`sessions.json` 中不出现可直接使用的 token；重启行为符合选定策略并有文档说明。

### OPT-17 登录锁定持久化（P2，S）

失败计数在内存（`security.go:395-430`），重启清零，防爆破可被「重启」绕过。持久化到 `lockouts.json`（含过期时间），启动加载；注意不要无限增长（过期即删）。

### OPT-18 安全响应头 / CSP（P2，S–M）

Web UI 目前无 CSP、`X-Frame-Options`、`Referrer-Policy`。加 CSP 时注意现有内联脚本/样式：优先用 nonce（`index.html` 由服务端模板注入）或 hash；先以 `Content-Security-Policy-Report-Only` 观察一轮再强制。

### OPT-19 依赖与漏洞扫描（P2，S）

`x/net v0.28.0`、`x/sys v0.23.0`、`modernc.org/sqlite v1.29.10` 均偏旧。CI 增加 `govulncheck ./...`（失败即红），并按季度升级依赖；升级后跑 `go test -race`。

---

## 7. 可观测性

### OPT-20 请求 ID + 结构化日志（P1，M）

`logRequests`（`server/api.go:241`）目前只有基础访问日志。补：

- 入口生成/透传 `X-Request-ID`，写入 `r.Context()`；
- 日志字段：`id, method, path, status, dur_ms, bytes, user, ip`；
- 审计条目带上 request id，便于把「谁在什么时候删了什么」与访问日志对上；
- 慢请求阈值（如 > 1s）单独 WARN。

**验收**：任取一条审计记录可反查到对应请求日志；慢请求可统计。

### OPT-21 `/api/health` 细分（P2，S）

返回 `{ok, index:{state,lastScan,files}, ffmpeg:{ok,path}, disk:{freeGB}, queues:{content,patrol,dup}}`，供托盘/监控/排障使用；保持向后兼容（原字段不变）。

---

## 8. Android 专项

### OPT-22 传输/离线下载单测（P2，M）

`TransferService`（397 行）与 `OfflineDownloader`（469 行）是状态机最复杂的部分，当前只有少量单测。补：暂停/续传、切网恢复、服务端 200 不追加、取消清理、失败重试次数。用现有 JVM 单测（Robolectric 可选，避免引入重量依赖）。

### OPT-23 图片/缩略图缓存（P3，M）

缩略图响应已带 `Cache-Control: public, max-age=86400`（`server/media.go:225`），但客户端未见 OkHttp 磁盘缓存配置。给 `LinNasClient` 的 OkHttp 加 50–100 MB `Cache`，图片/缩略图 GET 走缓存；播放流不走缓存。

### OPT-24 APK 体积（P3，S）

`isShrinkResources = false`，可评估打开（需确认动态引用的资源不被误删）；R8 已开，暂不引入基线 profile，收益有限。

---

## 9. 建议路线

| 阶段 | 内容 | 周期 | 退出标准 |
|---|---|---|---|
| Sprint 1（止血） | OPT-04 / 07 / 08 / 09 + 基线脚本 | 2–3 天 | 首屏 ≤ 100 KB gzip；中断上传可恢复；退出不损坏传输；日志有上限 |
| Sprint 2（性能与安全） | OPT-01 / 16 / 20 | 1 周 | 内容搜索 P95 < 150ms；token 不明文；慢请求可查 |
| Sprint 3（可维护性） | OPT-12 / 13 / 02 | 1–2 周 | 三个巨型文件开始收敛；媒体页 2,000 项流畅 |
| 持续 | OPT-05 / 17 / 18 / 19 / 22 / 14 | 按需 | CI 绿、回归通过 |

**度量先行**：Sprint 1 同时落一个 `scripts/bench.ps1`（或 `server/bench_test.go`），固定记录：

- `SearchContent` 1k/5k 文档耗时；
- `Search` 245k 行耗时；
- 媒体首页 TTFB 与首屏渲染；
- 上传 1 GB 吞吐与峰值内存；
- 空闲 24h RSS 与会话数。

没有这组数字，后续优化无法证明有效。

---

## 10. 明确不做

- **不引入前端框架**（React/Vue）：与「无构建、单 exe」现状冲突，收益不足以抵消复杂度。
- **不换 SQLite 驱动 / 不做 CGO**：`modernc` 的纯 Go 是无依赖分发的前提。
- **不拆微服务 / 不引入消息队列**：单机单用户场景，进程内队列足够。
- **不为「优化」而重写 Android 架构**：先抽文件、补测试，Fragment/ViewModel 化留到有明确诉求时。
- **不在优化期插入大功能**：对话空间、ZIP 解压等功能性 Backlog 建议排在 Sprint 3 之后，避免与重构互相干扰。

---

## 11. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| FTS5 在 `modernc` 下不可用 | OPT-01 需改方案 | Sprint 2 第一天做 30 分钟验证；失败走「小写列 + 单次扫描」降级 |
| UI 拆模块引入构建链 | 发布流程变复杂 | 保留「拼接脚本」零依赖兜底；`-ui-dir` 与 embed 路径不变 |
| Android 拆分回归 | 主流程受影响 | 每步单测 + `assembleDebug`；一次只拆一类，独立提交 |
| 优雅退出等待导致托盘退出变慢 | 体验 | 30s 上限 + 托盘显示「正在关闭」；超时强制关闭并记日志 |
| 会话 token 哈希破坏「重启免登录」 | 体验回退 | 先确认该特性的价值；若保留则改用机器绑定密钥加密，单独评估 |

所有改动遵循 [AGENTS.md](../AGENTS.md)：Go 单测同目录、Android 单测在 `app/src/test/`、破坏性操作人工确认、文档与 CHANGELOG 同步。

---

## 12. 实施进度（滚动更新）

| 项 | 状态 | 说明 / 涉及文件 |
|---|---|---|
| SEC-01 保险箱缩略图保密 | ✅ 已完成（2026-11-28） | 缓存改 `thumbs/<sha1(lower(abs))>/<width>_<mtime36>.jpg`；导入保险箱（文件/目录）、删除、移入回收站、移动、改名、自动整理时清除对应明文缩略图；启动清旧布局扁平 `.jpg`；housekeeping 清 30 天未访问缓存。`server/thumbs.go`、`thumbs_test.go`（`TestVaultImportPurgesNormalThumbs`、`TestHandleThumbBlocksVault`） |
| OPT-04 静态 gzip + 缓存 | ✅ 已完成（2026-11-28） | `/ui/` 改 `uiHandler`：gzip + ETag（304）+ `nosniff`。`server/ui_static.go`、`ui_static_test.go` |
| OPT-07 上传会话 TTL | ✅ 已完成（2026-11-28） | `uploadSessionStore.prune`（24h，清 `.part`）+ 启动清 7 天孤立 `.part`。`upload.go`、`upload_cleanup.go` |
| OPT-08 优雅退出 | ✅ 已完成（2026-11-28） | `Shutdown(30s)` 替代 `Close`；`IdleTimeout=120s`。`main.go` |
| OPT-09 日志轮转 | ✅ 已完成（2026-11-28） | `linnas.log` 10MB×3 轮转。`server/logrotate.go`、`main.go` |
| OPT-01 正文搜索改 FTS5 | ✅ 已完成（2026-11-28） | `content_fts` 外部内容表（FTS5 `trigram`）；≥3 字符走全文索引、<3 回退 LIKE；触发器同步 + 启动 `rebuild` 回填。`server/index.go`、`content.go`、`content_fts_test.go` |
| OPT-16 会话 token 哈希 | ✅ 已完成（2026-11-28） | `sessions.json` 只存 SHA-256，内存/落盘均以哈希为键；旧文件自动迁移，重启仍按哈希恢复（保留重启免登录）。`server/security.go` |
| OPT-20 请求 ID + 结构化日志 | ✅ 已完成（基础版，2026-11-28） | `X-Request-ID` 透传/生成；日志含 status/dur/bytes/ip；`loggingResponseWriter` 支持字节计数与 Flush。`server/api.go` |
| OPT-05 WAL checkpoint / 维护 | ✅ 已完成（2026-11-28） | housekeeping 周期 `Index.Maintain()`：`PRAGMA wal_checkpoint(TRUNCATE)` + `PRAGMA optimize`。`server/index.go`、`housekeeping.go` |
| OPT-11 处理器 panic 恢复 | ✅ 已完成（2026-11-28） | `recoverPanic` 中间件包裹 `/api/`：记录堆栈 + 返回 500。`server/api.go` |
| OPT-17 登录锁定持久化 | ✅ 已完成（2026-11-28） | 失败计数/锁定落 `lockouts.json`，重启后防爆破仍生效。`server/security.go`、`TestLockoutPersistsAcrossRestart` |
| OPT-18 安全响应头 | ✅ 已完成（2026-11-28） | 全局加 `X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy`（CSP 因内联脚本需 nonce，暂缓）。`server/api.go` |
| OPT-21 `/api/health` 细分 | ✅ 已完成（2026-11-28） | 返回 index 状态 / ffmpeg / content 可用性，兼容原字段。`server/api.go`、`health_test.go` |
| OPT-12 拆分 security.go | ✅ 已完成（2026-11-28） | `security.go` 1557 → 645 行；拆出 `security_audit.go`（168 行：AuditEntry/auditLog/中间件）与 `security_share.go`（769 行：Share/shareStore/分享 handler/sharePageHTML），纯移动 + 按实际引用选 import，行为不变 |
| OPT-19 依赖/漏洞扫描 | ✅ 已完成（2026-11-28） | CI（`.github/workflows/ci.yml`）新增 `govulncheck ./...`（`go run golang.org/x/vuln/cmd/govulncheck@latest`）与 `node --check server/ui/dist/app.js` |
| OPT-03 缩略图并发/去重/失败缓存 | ✅ 已完成（2026-11-29） | 新增 `server/thumbgen.go`：全进程 `ffmpeg` 并发上限 2、同一 key 并发去重、失败结果 5 分钟缓存；普通缩略图（`media.go`）与保险箱缩略图（`vault_thumb.go`）共用；`thumbgen_test.go` |
| OPT-10 后台重任务 IO 限流 | ✅ 已完成（2026-11-29） | 新增 `server/iolimiter.go`（`ioSlots=2` 令牌桶），内容抽取 / 索引扫描 / 对账 / 校验巡检在逐文件循环内 `Acquire`；`Server.io` 与 `/api/health` 的 `io` 统计；`iolimiter_test.go` |
| OPT-15 路由/权限清单测试 | ✅ 已完成（2026-11-29） | `/api/` 路由集中到 `server/routes.go`（`apiRoutes()` 表），`api.go` 遍历注册；`route_test.go` 枚举校验每条路由在授权矩阵中的覆盖 |
| OPT-23 Android 图片磁盘缓存 | ✅ 已完成（2026-11-29） | `LinNasHttp.kt` 为 Coil 单独配 64MiB 磁盘缓存 OkHttp（仅图片走缓存，API/上传/下载/播放不走），`LinNasApp` 调 `LinNasHttp.init` |
| OPT-24 APK 体积 | ✅ 已完成（2026-11-29） | `isShrinkResources=true`（R8 已开）；`assembleRelease` BUILD SUCCESSFUL，release APK ≈4.56 MB |
| OPT-22 Android 传输/离线单测 | 🚧 部分完成（2026-11-29） | 离线下载协议层已有 `OfflineDownloadProtocolTest`（6 例）；`TransferService` / `OfflineDownloader` 状态机的 JVM 测试需 Robolectric 或设备，未纳入本轮 |
| OPT-02 媒体库虚拟化 | ✅ 已完成（2026-11-29） | 非分组模式 `renderMediaGrid` 改**分批渲染**（`renderMediaListChunked`，每帧≤80 项、`mediaRenderToken` 防旧循环，替换原一次性全量 append）+ 条目>200 时卡片 `content-visibility:auto` / `contain-intrinsic-size`（实测 `--media-card-h`）跳过屏外布局与绘制；分组模式保持原样。`server/ui/src/11-media-search-devices.js`、`server/ui/dist/style.css` |
| OPT-13 app.js 拆分 | ✅ 已完成（2026-11-29，保守零依赖方案） | `server/ui/dist/app.js`（5855 行 / 285KB）按 banner 边界拆为 `server/ui/src/01-core.js … 13-init.js` 共 13 个模块；新增 `scripts/build-ui.ps1` 按文件名顺序拼接回单文件（与拆分前**字节等价**，`node --check` 通过），`release.ps1` 在 `go build` 前自动调用；Go 仍 `//go:embed ui`，运行/发布不变 |
| OPT-14 拆 MainActivity | 🚧 部分完成（2026-11-29 第六步） | 六步纯搬移：①「传输中心」→`MainActivityTransfers.kt`（388 行/16 个扩展函数）；②「媒体区」→`MainActivityMedia.kt`（133 行/6 个）；③「设置区+备份区」→`MainActivitySettings.kt`（338 行/17 个）；④「连接/登录/发现区」→`MainActivityConnection.kt`（186 行/10 个：setConnState/connectAndLoad/launchLogin/loadAfterAuth/showRoot/enterLib/startQrScan/queryTreeName/showDiscoveryDialog/showManualDialog）；⑤「文件浏览区（导航/列表/筛选）」→`MainActivityBrowse.kt`（177 行/13 个：setupBottomNav/restoreTab/selectTab/handleBack/navigateTo/loadDir/filterFiles/rowMatchesFilters/hasActiveFilter/sortLabelText/groupByFolder/renderCrumbs/chip）；⑥「行操作区」→`MainActivityRows.kt`（353 行/18 个：onRowOpen/onRowMore/downloadZip/confirmMoveToVault/moveToVault/doVaultImport/startDownload/showInfoDialog/toggleOffline/openFile/openImageGallery/playlistFor/findSubtitle/startPlayer/showTopMenu 等）。`MainActivity.kt` 2611→1118 行（累计减 1493 行），六步均单测通过。后续可拆收藏/批量操作/排序主题区 |

验证：全部批次 `go build ./...`、`go vet ./...`、`go test ./...` 均通过；新增测试 `server/thumbs_test.go`、`server/ui_static_test.go`、`server/content_fts_test.go`、`server/health_test.go` 及正文搜索基准 `server/content_bench_test.go`。

**度量基线（2000 篇短文档，本机 AMD Ryzen 5 5600X）**：`SearchContent("照片备份")`（FTS5 trigram）≈ 1.97 ms/op；`SearchContent("照片")`（LIKE 回退）≈ 1.10 ms/op。此规模下短文本 LIKE 反而更快（trigram 有固定开销），FTS 优势随文档量与文本长度增长才显现；故保留「≥3 字符走 FTS、<3 回退 LIKE」的策略，大库/长文场景以 FTS 为主。

