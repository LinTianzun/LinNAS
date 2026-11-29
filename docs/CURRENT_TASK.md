# 当前任务（CURRENT TASK）

> 这是一个「活」文件：记录此刻正在做 / 紧接着要做的事。稳定后的结论应迁移到 [TASK_HISTORY.md](TASK_HISTORY.md)，整体状态见 [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)。更新时间：2026-11-29。

## 进行中

- 服务端 **1.9.4**（OPT-26/27/28 一批用户请求改造）已完成并上线 52700；Android（未发布）**OPT-26 传输进度条 + 保险箱进度条 + 记录隔离** 已完成。**全部 12 项用户请求已交付**（Web：总览改版/三段式容量/六套主题/存储库卡片迁移/搜索文件夹/回收站网格/日志分页/音乐歌单；Android：上传进度条/保险箱记录隔离/保险箱进度条），单测/构建/浏览器实测通过，已 git commit。无进行中任务。

## 下一步（待办）

1. 按 [RELEASING.md](../RELEASING.md) 发布 **1.9.4** 产物到 `release/`（`release.ps1` 自动 build-ui + go build）；保险箱旧明文仍需在 UI 点「加密现有文件」迁移（破坏性、需确认）。
2. （可选）Android 侧 OPT-26 改动随下次 APK 发布（当前 1.8.17 vc26，改动脉及进度条/保险箱，建议递增到 1.8.18 vc27）。
3. （可选）优化计划剩余项：**OPT-02** 媒体库真正虚拟列表（现 `content-visibility` 跳渲染 + 分批渲染）、**OPT-14 第七步**（收藏/最近/筛选、批量操作区）、OPT-22 传输单测。
4. 完成 release 签名与 CI 发布自动化（见 [ROADMAP_BACKLOG.md](ROADMAP_BACKLOG.md) BL-002 / BL-003）。
5. （可选）在 Android 7 / 14 双版本补测关键路径；M10 单机基本回归已通过。
6. （可选）保险箱目录名加密（§6 方案 B：单容器 + 内部索引）。

## 阻塞 / 风险

- 单机基本回归已通过；完整多机型 / 系统版本矩阵未覆盖。
- APK 为 debug 签名，不是生产签名包。
- 保险箱传输记录接口 `GET /api/vault/transfers` 已上线但 Android 当前用本地状态渲染（不依赖该接口），后续可切换到服务端接口做跨端同步。

## 最近完成

- 2026-11-29 服务端 **1.9.4 OPT-27 Web 总览改版 + 六套主题 + 存储库卡片迁移**：总览页 hero 横幅 + 40% 环形 + 8 KPI 磁贴 + 两列卡（存储容量概览三段式 非存储库占用/存储库占用/可用 + 图例；存储趋势；媒体与内容统计；磁盘健康「还剩 X GB 可用」）+ 快捷入口 6 方块 + 近期活动；主题两套→六套（墨绿/墨蓝/琥珀/云白/青瓷/暖沙 + 跟随系统，顶栏下拉菜单）；存储库操作卡片从首页迁到存储空间页；`/api/storage/summary` 每库加容量。浏览器实测（hero/8 KPI/三段图例/趋势/磁盘健康/主题菜单 7 项/存储空间库卡）通过；已替换重启 52700 到 1.9.4。
- 2026-11-29 服务端 **1.9.4 OPT-28 搜索目录/日志分页/音乐歌单/保险箱传输记录**：`GET /api/search` 加 `type=dir|all` + `IndexHit.isDir`；`GET /api/audit/paged`（admin，分页+筛选，`/api/audit` 不变）；`GET/POST/PUT/DELETE /api/music/playlists`（按账号隔离）；`GET /api/vault/transfers`（保险箱传输记录与普通审计隔离）。`gofmt`（空）、`go vet`、`go test -count=1 ./...` 全绿。
- 2026-11-29 Android（未发布）**OPT-26 上传进度条 + 保险箱进度条 + 记录隔离**：上传进度条 400ms 定时刷新 + 分块内进度节流；保险箱下载改 `KIND_VAULT` 不进普通列表、通知栏脱敏；`VaultActivity` 加传输记录 + `LinearProgressIndicator`；`vaultUpload` 加 `onProgress`。新增 `TransferProgress.kt` + 22 单测；单测 37/37、assembleDebug 通过。
- 2026-11-29 Android（未发布）**OPT-14 第四步**：新增 `MainActivityConnection.kt`（186 行，10 个 internal 扩展函数）承接连接/登录/发现区；`MainActivity.kt` 1796→1624 行；单测 15/15、assembleDebug 通过。
- 2026-11-29 Android（未发布）**OPT-14 第三步**：新增 `MainActivitySettings.kt`（338 行，17 个 internal 扩展函数）承接设置页/备份区；`MainActivity.kt` 2117→1796 行；单测 15/15、assembleDebug 通过。
- 2026-11-29 Android（未发布）**OPT-14 第二步**：新增 `MainActivityMedia.kt`（133 行，6 个 internal 扩展函数）承接媒体区；`MainActivity.kt` 2242→2117 行；单测 15/15、assembleDebug 通过。
- 2026-11-29 Android（未发布）**OPT-14 第一步**：新增 `MainActivityTransfers.kt`（388 行，16 个 `internal fun MainActivity.*` 扩展函数）承接传输中心渲染；`MainActivity.kt` 2611→2242 行；14 个成员改 internal；单测 15/15、assembleDebug 通过。
- 2026-11-29 服务端 **1.9.3 媒体库渲染优化（OPT-02）**：非分组网格分批渲染（`renderMediaListChunked`，每帧≤80 项）+ 条目>200 时 `content-visibility:auto`/`contain-intrinsic-size` 跳过屏外布局绘制；分组模式保持原样。Playwright 实测视频 80 项(virt=false)/图片 712 项(virt=true, cardH=211px)/分组 18 组且 virt=false、0 控制台错误；已替换重启 52700 到 1.9.3。
- 2026-11-29 **Web UI 源码拆分（OPT-13）**：`server/ui/src/01-core.js … 13-init.js` 13 个模块 + `scripts/build-ui.ps1` 零依赖拼接（字节等价，`release.ps1` 自动调用），`server/ui/dist/app.js` 产物不变。
- 2026-11-29 Android **1.8.17**（vc26）设置页语义分组（服务器与安全 / 内容与服务 / 高级管理可折叠 / 外观·关于）+ 保险箱缩略图更稳（先占位后加载、失败回退图标、禁磁盘缓存、失败日志）。单测 15/15、assembleDebug/Release 通过。
- 2026-11-29 服务端 **1.9.2 在线更新定位修复**：自启（VBS）进程 cwd 常为 System32，`releaseDir()` 仅按 cwd 相对路径找不到仓库根 `release/`，`/api/app/version` 返回 404 → 客户端显示「服务端暂不支持在线更新检查」。现按 exe 相对位置查找 release 目录、自启脚本显式设置工作目录；客户端 404 优先显示服务端原因。
- 2026-11-29 Android **1.8.16**（vc25）保险箱体验修复：点图片改应用内看图（同目录滑动）、音视频仍播放器、其他类型点一下不再自动下载（下载仍在「⋯」菜单）；保险箱与主文件列表「⋯」新增普通单文件「下载」（保留打包 ZIP）；保险箱列表图片/视频显示解密缩略图（`GET /api/vault/thumb`，且对 `/api/vault/` 强制 no-store 不落盘）；主文件列表「⋯」新增「移入保险箱」（移动语义、未解锁先密码解锁）。单测 15/15、assembleDebug/assembleRelease 通过。

- 2026-11-28 服务端 **1.9.1 键盘操作与保险箱预览**：Web UI 新增成体系键盘快捷键（文件浏览方向键/Home/End/PgUp/PgDn 选择 + Shift 扩选 + 空格预览 + `u` 上传 / `n` 新建文件夹 / `r` 刷新 / `v` 切视图 / `Alt+←` 上一级；保险箱方向键选择 + Enter/空格预览 + Delete/Backspace + `u/n/m/l` 上传/新建/加密迁移/锁定 + `e` 导出 / `d` 下载；播放器 `j/l` ±10s、`k` 播放暂停、`f` 全屏、`p` 画中画、`n/b` 上下集、`[ ]` 调速；顶栏 `?` 与帮助弹窗）；保险箱列表图片/视频显示缩略图（`GET /api/vault/thumb`，解密流→ffmpeg 管道、仅内存缓存、锁定时清空），点击行/缩略图或按空格/回车直接预览。新增 `server/vault_thumb.go`、`TestVaultThumb`；`go test`/`vet`/`node --check` 与 Playwright 浏览器实测通过；版本 1.9.0 → **1.9.1**。

- 2026-11-28 服务端 **1.9.0（M23/M24）隐私保险箱静态加密**：`.lvault` 容器（AES-256-GCM、64KB 分块、512 字节固定头区、AAD 绑块索引）+ `encryptedFile`（Range/视频拖动按需解密）；**信封密钥层**（`vault.json` 只存 KEK 包裹的随机 VMK，CEK 用 VMK 包裹；旧 v1 的 `hash`=明文主密钥，解锁时自动升级清除）；**文件名加密**（磁盘名 token、显示名加密存容器头）；**一次性迁移** `POST /api/vault/migrate`（先统计后确认）+ Web「加密现有文件」按钮与未加密标记；Windows 保险箱目录自动「隐藏+系统」属性；上传/导入流式加密（不落明文临时文件），旧明文兼容读取/导出。新增 `server/{vault_keystore,vault_paths,vault_transfer,vault_migrate,vault_hide_windows,vault_hide_other}.go` 与 `server/{vault_encryption_test,vault_hide_windows_test}.go`；`go build` / `go vet` / `go test ./...` 全绿，隔离实例冒烟（文件名加密、Range、迁移、改密、v1 配置升级、隐藏属性）通过；版本 1.8.5 → **1.9.0**，产物 `release/linNas-server-1.9.0-windows-amd64.exe`（附 `.sha256`）。

- 2026-11-27 隐私保险箱静态加密 **M1 + M2**（未发布）：新增 `.lvault` 容器（AES-256-GCM、64KB 分块、512 字节固定预留头区、AAD 绑定块索引）与 `encryptedFile`（`io.ReaderAt`+`io.ReadSeeker`，Range/视频拖动只解目标块）；新增信封密钥层——`vault.json` 改为保存「被口令派生 KEK 包裹的随机 VMK」,不再保存 PBKDF2 派生值(旧格式的 `hash` 就是明文主密钥,解锁时自动升级并清除);上传/导入走流式加密写(明文只在内存停留一个 64KB 块)、下载/播放/导出走按需解密,列表大小取容器头 `plainSize`、显示名去掉 `.lvault`、`encrypted` 标记未迁移明文;改密码只重新包裹 VMK、不重写任何文件;旧明文文件保持兼容读取与导出。新增 `server/{vault_keystore,vault_paths,vault_transfer}.go` 与 `server/vault_encryption_test.go`,`go build` / `go vet` / `go test ./...` 全绿。
- 2026-11-27 服务端 **1.8.4（M19）开机自启修正**：启动文件夹 VBS 里写死的绝对路径指向改名前的 `linNas.exe`（1.7.0），导致每次登录都拉起旧版本、旧进程又占住 52700 让新版静默绑定失败；现启动时自动把脚本改写为当前 exe（`autostartHeal` + 日志），`GET /api/autostart` 返回 `target`/`stale`，托盘模式下端口被占改弹窗提示；新增 `server/autostart_test.go`。旧 exe 已改名退役，52700 现由 `linNas-server.exe` 1.8.4 提供服务。
- 2026-11-27 服务端 **1.8.2（M18）播放器与登录体验**：音乐播放模式改为三态单键（列表 ⥁ / 单曲循环 ⥂ / 随机 ⤨，点击循环切换并记忆，移除右侧重复/随机按钮）；睡眠定时显示 `🌙 mm:ss` 剩余并每秒刷新，菜单支持 15/30/45/60 分钟与自定义 1–600 分钟、关闭定时；侧栏存储库行高 ≥40px、选中/悬停竖条贯穿整行（修复 `.lib-list` 被 flex 压缩导致的裁切与内部滚动条）；登录会话写入 `sessions.json`，服务重启后无需重新登录（停机不计闲置超时，吊销/退出/删用户即时失效）。`go test/vet`、`node --check` 全绿，已重建部署 52700。
- 2026-11-27 服务端 **1.8.1（M17）体验改进**：`GET /api/disks/health` 增加 `totalGB` / `freeGB`（卷容量）与 UI 容量进度条；双击 exe 静默启动（隐藏控制台、自动开浏览器、托盘、`LINNAS_QUIET=1`、日志 `linnas.log`）；图片预览上一张/下一张与方向键；音乐音量记忆 + 均衡器/睡眠/静音/收藏；服务器自定义名称（`serverName`，作用于标题/品牌/扫码）；移除总览「规划中」占位卡；侧栏选中竖条。`go test/vet/build` 全绿，已重建部署 52700。

- 2026-11-27 服务端 **1.8.0 发布**：M16（内容搜索 + 自动整理）全部交付后，把 `server/config.go` 的 `const Version` 从 1.7.0 升到 1.8.0，并同步 README / PLAN / RELEASING / CHANGELOG / ARCHITECTURE / DEVELOPMENT_STATUS / TASK_HISTORY；重新构建 `linNas-server.exe` 并部署到本机 52700（启动信息与 `/api/health` 返回 1.8.0）。
- 2026-11-27 服务端 1.7.0：自动整理（批次 4）——新增 `server/organize.go` 与 `server/organize_test.go`；规则模型 `organizeRule{match{matchPathPrefix,exts,nameContains,kind,minSizeMB,maxSizeMB,olderThanDays}, action{moveTo,groupBy}}` 存 `organize.json`，`GET/POST/PUT/DELETE /api/organize/rules`；`POST /api/organize/preview` 只读预览、`/run` 单飞执行（`os.Rename`、同名加序号、跨库/只读/保险箱/回收站/排除跳过、上限 5000、`journal-<jobID>.jsonl`、完成后 `Index.UpdatePaths`）、`/undo` 倒序回搬、`/jobs` 最近 50 条、`/cancel`；全部接口 admin only，不删除文件。UI 存储空间页新增「自动整理」页签（规则列表 / 编辑对话框 / 预览前 50 条 / 执行确认 / 进度 / 作业历史与撤销）。真实环境端到端验收通过（6 文件预览=执行、索引即时可见、撤销完全回原位）。已构建并部署到本机 52700。
- 2026-11-26 服务端 1.7.0：内容搜索（批次 3）——正文索引 `server/content.go`（`content` / `content_meta` 表、后台抽取并发 2、单文件 ≤2MB、文本截断 1MB、UTF-8 优先 / GB18030 兜底；txt/md/log/csv/json/xml/html/htm/srt/ass/vtt 直读、docx/xlsx/pptx 抽取，PDF 未索引）与 `GET /api/search/content`、`GET /api/content/status`；索引扫描 / 对账完成后异步增量入队；UI 搜索范围切换（文件名 / 内容 / 全部）、片段高亮与索引状态提示；磁盘健康默认只显示承载已添加存储库的磁盘（`lib=all` 才返回全部）。已构建并部署到本机 52700。
- 2026-11-26 服务端 1.7.0：存储空间分析增强（批次 2）——校验巡检 `server/patrol.go`（quick/deep 签名、单飞可取消、只报告不修改、`file_sig` 表、`patrol.json` 历史 20 条）与 `POST/GET /api/storage/patrol/{start,status,cancel,last}`；磁盘健康 `GET /api/disks/health?lib=` 按存储库过滤；UI 新增「巡检」页签与磁盘健康「存储库」下拉；已构建并部署到本机 52700。
- 2026-11-26 服务端 1.7.0：存储空间分析增强（批次 1）——增长趋势 `GET /api/storage/trend`（7/30/90 天 + 总览 sparkline）、磁盘健康 `GET /api/disks/health`、空间告警阈值可配置与 `GET /api/alerts` / `POST /api/alerts/ack`；新增 `server/{trend,disk_health,alerts}.go` 与单测；已构建并部署到本机 52700。
- 2026-11-26 M10 真机基本回归通过（单设备，未发现阻断问题）。
- 2026-11-26 服务端 1.7.0：Web UI 总览仪表盘（六项 KPI + 容量 / 内容 / 快捷入口 / 近期活动 / 规划中五卡）与侧栏分组重构；主区全宽消除宽屏左侧死区；新增 `GET /api/overview` 与单测；已构建并部署到本机 52700（已提交 `b70a9f8` / `3beb836`）。
- 2026-11-26 服务端 1.7.0 修补：媒体库自动分页加载、回收站网格/列表缩略图、媒体库隐藏状态的睁眼/闭眼图标与徽标；已构建并部署到本机 52700（提交 `d9590bf`）。
- 文档补全与对齐：commit `f72a517`、`faefea0`，已推送 GitHub `origin/main`。
- M13：Android v1.8.0 体验升级（传输中心 / 多选批量 / 生物识别 / 版本检查 / 播放器重做 / 媒体分组 / 视觉打磨）。
- M12：Android v1.7.0 对齐服务端 v1.7.0。
- M11：服务端 v1.7.0（索引增量 + 对账、安全加固、多媒体增强、存储分析、媒体库排除）。