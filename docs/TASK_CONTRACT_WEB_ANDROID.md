# 任务契约：Web 功能增强 + Android 传输修复（并行批次）

> 本文件是本批次多个并行子任务的**唯一接口契约**。所有子任务必须严格按此契约实现，
> 不要自行改名或改动字段，避免并行分支合并冲突。
> 契约达成：各子任务完成后，Web UI 与 Android 端能对上号。

## 0. 全局约定

- Web UI 源码真源：`server/ui/src/*.js`（13 个模块，按文件名排序由 `scripts/build-ui.ps1`
  拼接成 `server/ui/dist/app.js`）。**改 JS 必须改 `server/ui/src/` 下的模块**，
  不要直接改 `server/ui/dist/app.js`（那是产物）。
- CSS：新增样式写在 `server/ui/dist/style.css` 末尾（统一追加），或
  `server/ui/dist/features.css`（若新建，必须在 `index.html` 的 `<head>` 里用
  `<link rel="stylesheet" href="features.css">` 引入）。**不要改动已有 CSS 块**，
  避免与并行任务冲突。
- HTML：新增节点写在 `server/ui/dist/index.html` 对应 view 内。
- Go 后端：新增接口必须同时在 `server/routes.go` 的 `apiRoutes()` 表里注册，
  并保证 `server/route_test.go` 通过（该测试会校验鉴权覆盖）。
  写操作必须在 `server/security.go` 的 `authorize` 里正确守卫角色。
- 版本：本批次**不改版本号**（服务端仍 1.9.3，Android 仍 1.8.17），
  版本号由主 agent 在全部合并后统一升。
- 单元测试：Go 测试与实现同目录（`*_test.go`）；Android 测试放
  `android/app/src/test/java/com/linnas/app/`。

## 1. 搜索支持文件夹（后端 + 前端）

### 后端

`GET /api/search?q=xxx&lib=lib1&limit=100&type=file|dir|all`

- `type` 缺省 = `file`（**保持现有行为不变**，Android 客户端不受影响）。
- `type=dir` 只返回文件夹；`type=all` 文件 + 文件夹都返回。
- 响应：数组，元素在现有 `IndexHit` 基础上**新增字段** `isDir`（bool，缺省 false）。
  ```json
  { "libId":"lib1", "path":"/lib1/电影", "name":"电影", "size":0,
    "modTime":1795923293, "kind":"dir", "isDir":true }
  ```
- `kind` 对文件夹取 `"dir"`。
- 实现位置：`server/index.go` 的 `Index.Search` / `searchNameFTS` / `searchNameLike`。
  - FTS 路径：`files_fts MATCH ?` join `files`，把 `AND files.is_dir = 0` 换成按 `type` 决定。
  - LIKE 路径：`name LIKE ? ESCAPE '\'` 同样按 `type` 决定 `is_dir` 条件。
  - 排序：先按 `is_dir DESC`（文件夹在前还是文件在前按实现自洽，但**必须稳定**），
    再按 `CASE kind WHEN 'video' THEN 0 WHEN 'image' THEN 1 WHEN 'audio' THEN 2 ELSE 3 END`，
    再按 `name`。
- `server/api_index.go` 的 `handleSearch` 读取 `type` 参数并传给 `Search`；
  `filterHits` 需要放行目录（当前遇到 `st.IsDir()` 会丢弃）——改为：**目录**保留，
  文件仍按原逻辑校验（存在、不在保险箱内）。
- 目录条目 size = 0。

### 前端

`server/ui/src/11-media-search-devices.js`：

- 搜索范围分段 `#search-scope` 从 3 档扩到 4 档：
  `文件名(file)` / `文件夹(dir)` / `内容(content)` / `全部(all)`。
  默认仍是 `all`。`state.searchScope` 新增取值 `"dir"`。
- `dir` 档：`GET /api/search?q=&type=dir&limit=200`，只显示文件夹结果，
  用文件夹图标，点击直接进入该目录（复用现有 `openPath(vp)`）。
- `all` 档：`GET /api/search?q=&type=all&limit=200`（一次请求拿全），
  结果里按 `isDir` 分成「文件夹」与「文件」两组，文件夹组在前。
- `file` 档：`GET /api/search?q=&limit=200`（不变）。
- 搜索页顶部 `#search-content-status` 仍显示内容索引进度。

## 2. 操作日志分页器（后端 + 前端）

### 后端

新增 `GET /api/audit/paged?offset=0&limit=50&q=&action=`

```json
{ "items": [ {AuditEntry...} ], "total": 137, "offset": 0, "limit": 50 }
```

- `items` 为 `AuditEntry` 数组，**顺序与现有 `/api/audit` 一致（倒序，最新在前）**。
- `total` = 总条数（受 `q`/`action` 过滤后的条数）。
- `offset` 默认 0，`limit` 默认 50、最大 500。
- `q`：对 `Action`/`User`/`Path`/`Target` 做不区分大小写的包含匹配。
- `action`：按 `Action` 精确匹配（可选）。
- **不要改动现有 `GET /api/audit`**（Android `AuditActivity` 依赖它返回数组）。
- 实现位置：`server/security_audit.go`（`auditLog` 增加 `Page`/`Count` 方法）
  + `server/security_share.go`（`handleAuditPaged`）+ `server/routes.go` 注册。
- 权限：与现有 `/api/audit` 相同（admin only）。

### 前端

`server/ui/src/13-init.js` 的 `loadAudit()` 改为走 `/api/audit/paged`，
并新增分页控件：

- `#view-audit` 内新增 `<div class="pager" id="audit-pager"></div>`。
- 分页器：上一页 / 页码 / 下一页 / 每页条数选择（20 / 50 / 100 / 200）。
- 显示「共 N 条 · 第 X-Y 条」。
- 切页只重渲染列表，不整页刷新。
- 新增筛选输入框 `#audit-q`（按用户/动作/目标搜索）与动作下拉 `#audit-action`，
  放在列表上方；输入变化时回到第 1 页重新查询（防抖 300ms）。
- 分页器样式写在 `features.css`（`.pager` 前缀）。

## 3. 音乐自定义歌单（后端 + 前端）

### 后端

新增 4 个接口（全部登录角色可用，操作只影响**当前账号自己的**歌单）：

- `GET /api/music/playlists` →
  ```json
  { "playlists": [ { "id":"pl_ab12cd", "name":"通勤", "items":[
      {"path":"/lib1/music/a.mp3","name":"a.mp3","size":123,"modTime":1795923293} ],
      "createdAt": 1795923293, "updatedAt": 1795923293 } ] }
  ```
- `POST /api/music/playlists` body `{name, items?}` → 新建，返回该歌单。
- `PUT /api/music/playlists` body `{id, name?, items?}` → 更新（名字与曲目都可改），返回该歌单。
- `DELETE /api/music/playlists?id=pl_xxx` → 删除。

实现位置：新文件 `server/music_playlists.go`。
- 持久化：`<DataDir>/playlists.json`，结构
  `{ "playlists": { "<username>": [ {...playlist...} ] } }`。
  与 `shares.json` / `sessions.json` 同样的「临时文件 + rename 原子写」模式，
  参考 `server/security_share.go` 里的 shareStore 实现。
- `id` 生成用 `randHex(6)`（仓库里已有，见 `security_share.go`）。
- `items` 里每项至少 `{path, name}`，`size`/`modTime` 可选（前端补）。
- 歌单只存路径引用，不复制文件；删除歌单不删文件。
- 每个账号独立，管理员也只看自己的歌单。
- 注册路由时 4 个接口都要写权限守卫（`authorize` 里允许所有登录角色）。

### 前端

`server/ui/src/10-music.js`：

- 音乐列表上方新增「歌单」区域（放在 `#music-chips` 上方或旁边）：
  - 一个歌单下拉/列表，显示用户歌单名 + 曲目数；
  - 「全部歌曲 / 收藏 / 每个歌单」作为筛选维度；
  - 「+ 新建歌单」按钮 → 弹窗输入名字；
  - 选中某个歌单时，列表只显示该歌单的曲目；
  - 每首歌右侧增加「加入歌单」按钮（弹出歌单列表，单选加入）；
  - 歌单视图下每首歌有「移出歌单」按钮；
  - 「保存/更新歌单」按钮把当前筛选结果写入歌单（可覆盖曲目列表）。
- 曲目顺序：`state.music.list` 里的下标要用 `path` 做 key，
  不能依赖数组顺序（歌单曲目是子集）。
- 播放时若当前曲目不在 `musicState.list`（来自歌单），要能播放。
  做法：把歌单曲目**合并进** `musicState.list`（在末尾追加不存在的 path），
  这样 `playMusic(i)` 的逻辑不用大改。
- 新增样式写在 `features.css`（`.mplaylist-` 前缀）。

## 4. Android：上传进度条没效果

**根因**：`refreshTransfers()` 只在手动操作时调用（见 `MainActivityTransfers.kt`），
上传过程中没有任何定时刷新，所以 `LinearProgressIndicator` 永远停在 0%。
另外 `LinNasClient.upload` 只在**每个 5 MiB 分块上传完成后**回调 `onProgress`，
小文件整个过程只回调一次（0 → 100%），看不到过程。

修复要求：

1. `MainActivityTransfers.kt` 新增一个定时刷新器：
   ```kotlin
   private var transferTicker: Handler? = null
   internal fun MainActivity.startTransferTicker() { ... }
   internal fun MainActivity.stopTransferTicker() { ... }
   ```
   - 用 `Handler(Looper.getMainLooper())` 每 **400ms** 调一次 `renderUploads()`
     （只刷上传区即可，别整页 `refreshTransfers()`，避免离线/下载区闪烁）。
   - 只在「传输」页签可见时跑（`MainActivity.kt:143` 那处 `currentTab == R.id.tab_transfers`
     的分支已经是刷新时机），离开页签时停掉；`onDestroy` 必须停掉，避免泄漏。
   - `renderUploads()` 里要把 `tprog` 进度条更新逻辑做成**幂等且真的会变**：
     现在的写法 `if (bar.progress != target) bar.setProgressCompat(target, true)` 在
     `bar.progress` 未及时刷新时会误判；改成用一个 tag 记住上次设置的百分比再比较。

2. `LinNasClient.upload` 增加**分块内进度**：把已上传字节按
   `sent + 本块已读字节` 传给 `onProgress`（节流到每 ≥256KB 或每 100ms 一次，
   避免回调过频）。注意续传时 `sent` 起点是 `init.received`。

3. 上传完成/失败/暂停/取消时状态文字要正确（沿用现有 `tstate` 逻辑）。

## 5. Android：保险箱上传下载记录不进正常日志与页面 + 保险箱进度条

### 5.1 服务端：保险箱传输记录与普通操作日志分离

- 新增 `GET /api/vault/transfers` → 保险箱专属传输记录列表：
  ```json
  { "items": [ { "id":"vt_ab12", "time":1795923293, "user":"alice",
    "kind":"upload|download|import|export", "name":"a.mp4",
    "size":1234, "path":"/sub/a.mp4" } ] }
  ```
- 记录来源：保险箱的上传 / 下载 / 导入 / 导出动作。
  - 服务端 `server/vault.go` 里 `handleVaultUpload` / `handleVaultImport` /
    `handleVaultExport` / `handleVaultRaw`（下载）成功后写入保险箱专属记录。
  - 新文件 `server/vault_transfers.go`：
    - `vaultTransferStore`，持久化 `<DataDir>/vault-transfers.json`，
      结构 `{ "items": [ {...} ] }`，最多保留 **200** 条（新的在前）。
    - 线程安全（`sync.Mutex`）+ 原子写（临时文件 + rename）。
  - 下载（`/api/vault/raw`）是 GET 且带 `dl=1` 才算「下载」；
    普通预览（在线看图/播放）**不**记入。

- **从普通操作日志里排除保险箱的传输动作**：
  - `server/security_audit.go` 的 `auditActions` 目前有 `{"/api/vault", "保险箱"}`，
    这会让 `/api/vault/upload`、`/api/vault/import`、`/api/vault/export`
    全部落进普通操作日志。
  - 改为：把 `/api/vault` 的传输类子路径从通用审计里排除
    （在 `shouldAudit` 或 `auditAction` 里精确排除
    `/api/vault/upload`、`/api/vault/import`、`/api/vault/export`、`/api/vault/raw`），
    只保留非传输的保险箱动作（如 setup / unlock / lock / delete / mkdir / 改密）在普通日志。
  - 保险箱页自己展示「传输记录」区块（见 5.3）。

### 5.2 Android：保险箱的上传/下载不进入普通传输列表

- `VaultActivity.kt` 里：
  - **下载**：现在是 `Downloads.enqueue(...)` 走系统 DownloadManager，
    记录会出现在系统下载里（不算「App 内日志/页面」），但**上传**会走普通上传队列吗？
    → 现状 `client.vaultUpload(...)` 直接在 VaultActivity 里调，不进 `UploadService`，
    所以普通传输页看不到上传。但**下载**用了 `Downloads.enqueue`，需要确认它不会污染
    普通的下载列表页——请核查 `Downloads.kt` 与 `TransferStore` 的关系，
    确保保险箱下载**不进** App 内普通「下载」列表。
  - **审计日志**：Android `AuditActivity` 拉 `/api/audit`，服务端已排除保险箱传输
    → 自动生效，无需改 Android。**但**要确认 Android 侧没有本地审计缓存。
  - 若 `Downloads.enqueue` 会写进 App 内下载记录（`TransferStore`），则必须为保险箱下载
    单独走一条路径，不写 `TransferStore`，或加 `kind` 字段区分并在普通下载页过滤。

### 5.3 Android：保险箱新增上传/下载进度条

- `VaultActivity.kt` 新增「传输记录」区块（在保险箱列表上方或下方）：
  - 显示保险箱内的上传/下载任务：名称、大小、进度条、状态。
  - 上传：从 `client.vaultUpload` 的流式读取里回调已读字节 → 进度百分比。
    `LinNasClient.vaultUpload` 需要增加 `onProgress: (Long) -> Unit = {}` 参数
    （**加在末尾并给默认值**，保持现有调用点兼容）。
  - 下载：改用 App 自己的下载通道以便拿到进度。优先复用 `TransferService`/
    `TransferStore` 的 `kind` 字段区分（新增 `KIND_VAULT`），在普通下载列表页
    **过滤掉** `KIND_VAULT` 的条目，但在保险箱页显示。
    - 若复用 `TransferStore` 成本过高，可退而求其次：用 `HttpURLConnection`
      自建一个简单的保险箱下载器（带进度回调 + 进度条），写到应用私有目录。
      **二选一，但必须实现进度条**。
  - 进度条用 `com.google.android.material.progressindicator.LinearProgressIndicator`，
    与 `item_transfer.xml` 风格一致（可复用同一个 layout，但 id 不同）。
- 保险箱记录要能区分「进行中」与「已完成」，完成后可以清除。

## 6. 各子任务的验收

- Go：`cd server && gofmt -l .` 无输出；`go vet ./...`；`go test -count=1 ./...` 全绿；
  `server/route_test.go` 通过。
- JS：`node --check server/ui/dist/app.js` 通过（改完先跑
  `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-ui.ps1` 重新拼接）。
- CSS：花括号配平（可用 `node -e` 简单计数校验）。
- Android：`cd android && .\gradlew.bat --no-daemon :app:testDebugUnitTest :app:assembleDebug`
  BUILD SUCCESSFUL。
- 不提交构建产物（`release/`、`*.apk`、`server/*.exe`）。
