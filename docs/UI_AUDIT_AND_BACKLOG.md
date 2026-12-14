# LinNAS UI 审查 + 后续清单（UI AUDIT & BACKLOG）

> 生成时间：2026-12-03（Asia/Shanghai）｜基线：服务端 **1.9.7** / Android **1.8.18**（vc27）
> 状态复核（2026-12-03，服务端 **1.9.8** / Android **1.8.19** vc28）：BL-010 / BL-011 / BL-012 经核实**均已交付**，详见第三节排序说明；当前新功能仅剩 BL-016。
> 本文把「双端 UI 布局/样式/字体/动效审查」结论 + 跨文档整理的「后续可做清单」合并为一页，作为后续工作的单一参考点。
> 方向性构想见 [FEATURE_ROADMAP.md](FEATURE_ROADMAP.md)；任务级 backlog 见 [ROADMAP_BACKLOG.md](ROADMAP_BACKLOG.md)。

---

## 一、双端 UI 审查（样式 / 布局 / 字体 / 动效）

### A. Android（`android/`，Kotlin + XML，无 Compose）

设计系统见 [DESIGN.md](../DESIGN.md)，落点在 `res/values/`。

**做得好的（保持）**

| 方面 | 现状 |
|---|---|
| 颜色分层 | 11 个语义 attr（`lInk/lSurface/lSurfaceHigh/lOutline/lText/lTextDim/lPrimary/lOnPrimary/lDanger/lSuccess/lIsLight`）→ 主题色板，布局禁止写死色值 |
| 主题 | 6 套（墨蓝/墨绿/琥珀深色；云白/青瓷/暖沙浅色），`ThemeStore` 切换 |
| 字号 | `text_xs 11sp → text_2xl 24sp` 7 档 token（`dimens.xml`），禁止裸 `sp` |
| 行高 | `line_xs 15 → line_lg 28dp` 4 档 token |
| 间距 | 4dp 节奏 `space_1/2/3/4/6/8` |
| 圆角 | `radius_sm 8 / md 12 / lg 16 / xl 20 / pill 999dp` |
| 触达 | `touch_target 44dp`、`row_min_height 64dp`、`button_height 44dp` |
| 排版 | `styles.xml` 有 `TextDisplay/Heading/Subheading/Body/Caption/Overline` + `letterSpacing`（大标题负字距） |
| 层级 | 扁平化：`cardElevation=0`，靠明度差 + 1dp 描边，不做投影 |
| 按压 | 统一 `<ripple>`（`bg_ripple` / `bg_button_*`） |

**缺口 / 待优化**

1. **动效几乎缺失（最大缺口）**：无 `res/anim/` 目录；`themes.xml` 无 `windowAnimation` / `activityOpen` / `sharedElement` / `windowEnterTransition`。除 ripple 按压外无过渡——页面跳转、对话框、列表项进出都是硬切。
   - → 补 `res/anim/`（`fade_in/out`、`slide_in_bottom`、`slide_out_bottom` 等）+ 主题 `windowAnimation`，或用 `MaterialSharedAxis` 转场。
   - → 列表增删 / 对话框进出加 `LayoutAnimationController` / `Animator`（尊重系统「移除动画」设置）。
2. **对比度与 200% 字体未纳入 CI**：`ThemeContrastTest` 是基础，但 6 主题 × `lTextDim` 相对 `lInk` 的对比度、以及大字体（fontScale）下的布局溢出需系统检查。
3. **动态生成视图的可达性**：Kotlin 动态构造的 View 需逐个确认 `contentDescription` / `importantForAccessibility`（TalkBack）。
4. **主题切换只靠 `recreate()`**：`DESIGN.md` 已说明动效交给系统，但主题切换瞬间会闪一下，可评估 `windowBackground` 缓冲。

### B. Web（`server/ui/`，单文件 `dist/app.js` + `dist/style.css`，Go `//go:embed`）

**做得好的（保持）**

| 方面 | 现状 |
|---|---|
| 主题 | 6 套 CSS 变量（与 Android token 对齐），顶栏下拉切换 + 跟随系统 |
| 字体栈 | `--font-ui: "Segoe UI Variable Text" → "Microsoft YaHei" → system-ui`；`--font-mono: Cascadia/Consolas` |
| 数字对齐 | 容量/计数/时间统一 `font-variant-numeric: tabular-nums`（`.lc-meta/.sz/.atime` 等） |
| 动效体系 | `--ease-out` / `--ease-emph` 缓动变量；`page-in` / `panel-in` / `dlg-in` / `toast-in` / `menu-in` / `bkd-in` / `led-breathe` / `disc-spin` 等成套 |
| 可达性 | 全局 `:focus-visible` 琥珀描边；`@media (prefers-reduced-motion: reduce)` 全局关动画（6 处） |
| 层级 | 分层表面（`--surface-1/2/3`）+ 阴影体系（`--shadow-1/2/3`）；顶栏 `backdrop-filter` 毛玻璃 |
| 并行安全 | 新功能样式进 `features.css`（不改 `style.css`），复用变量 |

**缺口 / 待优化**

1. **字号无 token（最大缺口）**：`style.css` 有 **261 处裸 `px` 字号**（`11px/11.5px/12.5px/13px/13.5px/14px/14.5px/15px/17px/21px`…），无 `--fs-*` 规模。间距/圆角/阴影都 token 化了，唯独字号散落。
   - → 建 `--fs-xs/caption/sm/base/lg/xl/display` 字号规模，逐步替换裸值（可先收敛到 8 档）。
2. **半像素字号**：`11.5px / 13.5px / 14.5px / 21px` 这类奇数值在非整数缩放下渲染不一致，建议归并到整数档。
3. **移动端窄屏复检**：侧栏抽屉（`.sidebar` + `.nav-mask`）在 `<640px` 的过渡、`dialog` 宽度（`min(360px,92vw)` 已较好）在极窄屏的表现、触控目标 ≥44px 需真机复检。
4. **`backdrop-filter` 性能**：顶栏 + backdrop + `blur(14px) saturate(1.4)` 在低端机滚动可能掉帧，可加 `will-change` 或降级方案。
5. **动画一致性**：`--ease-*` 已成体系，但部分过渡仍用裸 `ease`/`linear`（如 `.side-add`、`.up-item .bar`），可统一到缓动变量。

### C. 双端一致性总览

| 维度 | Android | Web | 结论 |
|---|---|---|---|
| 主题数量 | 6 | 6 | ✅ 对齐 |
| 颜色分层 | 语义 attr | CSS 变量 | ✅ 对齐 |
| 字号 | token（7 档） | **裸 px（261 处）** | ⚠️ Web 缺 token |
| 间距/圆角 | token | token | ✅ 对齐 |
| 动效 | **仅 ripple，无转场** | 成套转场 + reduced-motion | ⚠️ Android 缺失 |
| 无障碍 | TalkBack 待系统检查 | focus-visible + reduced-motion | ⚠️ Android 待补 |
| 数字对齐 | — | tabular-nums | Web 独有（Android 可评估等宽数字） |

---

## 二、后续可做清单（新增功能 / 性能 / UI / 操作）

> 优先级：**P0** 发布门槛 ｜ **P1** 高价值 ｜ **P2** 质量/体验 ｜ **P3** 可选。
> 量级（单人粗估）：S ≤1 天 ｜ M 2–4 天 ｜ L 1–2 周 ｜ XL >2 周。
> 已从历史 backlog 中剔除 1.9.0–1.9.7 已交付项（M23 引导、硬件转码、上传 16MiB+缓冲池、Zip 并行读+BestSpeed、静态资源缓存、P0 安全加固、分享增强、播放进度等）。

### 1. 新增功能（P1，方向见 FEATURE_ROADMAP）

| ID | 事项 | 量 | 说明 / 依赖 |
|---|---|---|---|
| ~~BL-011~~ | ✅ ZIP 预览与安全解压（**已交付**） | — | `server/zip_extract.go`：只读列目录 + 选择性解压 + 后台任务/进度/取消；拒绝穿越/盘符/`..`/符号链接/设备名、限制条目数·总大小·压缩比（炸弹）、`.part` 原子改名。见 `zip_extract_test.go` |
| ~~BL-012~~ | ✅ 上传收集箱 inbox（**已交付**） | — | `server/inbox.go`：仅上传不可浏览、限时/限大小/限类型、管理员审核后归档/丢弃、公开上传页。见 `inbox_test.go` |
| ~~BL-010~~ | ✅ 对话空间 MVP（**已交付**） | — | `server/space.go`：Web↔Android 同账号互发文字/文件、附件配额/单文件上限/保留清理、引用回复、离线 client_id 幂等补齐、账号隔离。附件存 `space.db`+`space/files/`，与可重建的 index.db 分离。见 `space_test.go` |
| ~~BL-016~~ | ✅ 自动化异地备份（**已交付**） | — | `server/backup.go` + `backup_restore.go`：定时（`startBackupScheduler`，5min 检查 + `BackupIntervalHours` + 失败 30min 退避）、加密 `.lnbak` 归档（PBKDF2 120k + AES-GCM 分块）、单飞/历史/保留裁剪（`BackupKeep`）、DB 一致快照、失败告警（notifications）、恢复演练（`-restore-backup` 命令 + `/api/system/backup/verify` 校验）。见 `backup_test.go` |
| BL-016 | 自动化异地备份 | M–L | 定时/增量/加密 + 失败告警 + 恢复演练（`backup-data.ps1` 为基础） |
| — | 跨设备播放进度扩展 | S | 已有基础同步，可扩展字幕/倍速偏好同步（可选） |
| — | 更强内容搜索 | M | PDF 正文索引（现未索引）、图片 OCR（远期可选） |

### 2. 性能优化（P2，已扎实，补尾）

| 项 | 量 | 说明 |
|---|---|---|
| OPT-02 媒体库真正虚拟列表 | M | 现为 `content-visibility` + 分批渲染，未做真虚拟滚动；712+ 项大库可再省 |
| OPT-14 第七步 | ✅ | 已完成（2026-12-03）：收藏/最近/筛选、批量操作区拆到 `MainActivityFavorites.kt`（223 行 / 13 扩展函数），`MainActivity.kt` 1201→985 行；七步累计 2611→985 行。单测 72/72、assembleDebug 通过 |
| 上传并发调优 | S | 已有 4 路并行+断点续传；复核 16MiB 分块高带宽吞吐基线 |
| BL-022 容量基线 | ✅ | 已完成（2026-12-15）：`capacity_baseline_test.go` 规模可配 benchmark + WAL/分页回归，5600X/5000 文件 Scan 9147 files/s、Reconcile 55425 files/s |
| 转码管道缓冲 | S | ✅ 已完成——`transcode.go` `streamVideo` stdout `io.Copy` → `sync.Pool` 复用 512 KiB + `io.CopyBuffer`（`server/transcode.go`，单测 `transcode_copy_test.go`） |

### 3. UI / 体验优化（P2，本次审查产出）

| ID | 项 | 端 | 说明 |
|---|---|---|---|
| UI-A1 | **Web 字号 token 化** ✅ 1.9.8 | Web | 建 `--fs-*` 规模，收敛 261 处裸 px + 半像素值（**UI 最大缺口**）——已完成，`style.css`/`features.css` 全量改 `var(--fs-*)` |
| UI-A2 | **Android 补转场动效** ✅ 1.8.19 (28) | Android | 加 `res/anim/` + 主题 `windowAnimation`；页面/对话框/列表进出过渡（**Android 最大缺口**）——已完成，`WindowAnimations.LinNas` + `.Player` 挂三基主题全覆盖 |
| UI-A3 | 动画缓动统一 | Web | ✅ 已完成——`style.css` 8 处一次性交互过渡的裸 `ease` 统一为 `var(--ease-out)`；无限循环动画（`led-breathe`/`opindet`/`disc-spin`/`eq-bounce`）与音乐进度条（`mp-bar`）按语义保留 `ease-in-out`/`linear` |
| UI-A4 | `backdrop-filter` 性能 | Web | 顶栏毛玻璃低端机掉帧评估，加 `will-change` 或降级 |
| UI-A5 | 移动端窄屏复检 | Web | 侧栏抽屉 `<640px`、dialog 极窄屏、触控目标 ≥44px 真机复检 |
| UI-A6 | 对比度 + 大字体纳入 CI | Android | 6 主题 × `lTextDim` 对比度、fontScale 200% 布局溢出 |
| UI-A7 | 动态视图可达性 | Android | ✅ 已完成——文件/媒体列表·网格适配器在绑定时按实际图标类型设置 `contentDescription`(文件夹/视频/图片/音乐/文件/存储库图标,缩略图=封面),`FileGridAdapter`/`FileListAdapter` `onBindViewHolder`;XML 静态图标本已有 `contentDescription`。剩余动态构造 View(对话框/Sheet)建议后续真机 TalkBack 逐个复检 |
| UI-A8 | 保险箱目录名加密 | 服务端 | §6 方案 B（单容器+内部索引），文件名全加密闭环 |
| UI-A9 | 保险箱传输记录跨端同步 | ✅ | 已完成（2026-12-15）：`GET /api/vault/transfers` 已上线，Android `VaultTransferHistory.kt`/`VaultActivity` 接入服务端历史并在接口失败时降级本地记录，单测通过 |
| UI-A10 | 通知中心 | 双端 | 上传/备份完成、空间不足、巡检失败等事件通知（可配置、不含敏感内容） |
| BL-024 | 国际化 | 双端 | Android `strings.xml` 抽取、Web 文案集中（现中英混杂） |

### 4. 操作 / 工程 / 运维优化

| ID | 项 | 量 | 说明 |
|---|---|---|---|
| BL-003 | CI 发布自动化实测 | S | `release.yml` 已就位，**待首次打 tag 实跑通** |
| — | 发布 1.9.4+ 产物 | S | 按 [RELEASING.md](../RELEASING.md) 跑 `release.ps1` 出包 |
| — | Android 多机型补测 | M | Android 7 / 14 双版本 + 只读账号场景（M10 单机已过） |
| BL-021 | 可观测性 | M | ✅ 请求 ID/结构化日志/健康检查细分 + 审计日志轮转（2026-12-09）；剩余日志告警接入 |
| BL-023 | 安全加固收尾 | ✅ | 已完成（2026-12-15）：CSP、公开认证 IP 限速、令牌恒定比较、锁定持久化复核 |
| BL-020 | 测试补齐 | ✅ | 已完成（2026-12-15）：WebDAV Range、上传清理/隔离、Android 筛选/降级/版本检查、索引并发、传输文案、锁定、容量基线 |
| BL-025 | 发布工程 | S | 版本号自动递增 + git log 生成 CHANGELOG 草稿 |

---

## 三、建议排序

> 状态更新（2026-12-03）：BL-003 发布链路、UI-A1 Web 字号 token 化、UI-A2 Android 转场动效、
> BL-010 对话空间、BL-011 ZIP 安全解压、BL-012 上传收集箱、BL-016 自动化异地备份 **全部已交付**。
> 经逐项核实，原清单 P1 新功能**已全部落地**（本轮另补齐 `space.go` 缺失的业务逻辑单测）；
> 性能项 OPT-14 第七步已收尾；**OPT-02 / OPT-15 经核实也已交付**（OPT-02 分批渲染 `renderMediaListChunked` + `content-visibility` 在 `server/ui/dist/app.js`，OPT-15 静态资源 gzip/ETag 启动级缓存在 `server/ui_static.go`）。
> 剩余为 UI 细节（UI-A3…A10）、可选的 OPT-02「真虚拟滚动」进一步收尾，以及需人工执行的 BL-003 端到端发版实测。

> **组件级核对（2026-12-04，spec §7.4/7.6/7.8/7.10/7.11）**：对 Web 生产 `style.css` 逐类比对方案 demo 组件规范，结论 = **视觉 token 层全部对齐，无需改代码**。生产 Web 用自己的既有类名（非 mockup 的 `.pill/.tog/.tbl/.fld`），但 token 全用对——
> - **Pill/徽标（§7.4）**：`.badge-cur`/`.lc-badge`/`.music-chip`/`.df-keep`/`.ov-plan-badge` 等全用 `border-radius:999px` + `--fs-xs`/`--fs-2xs` + `--muted`/`--accent-soft`/`--line`（999px≈99px 圆角，等价）。
> - **开关/复选（§7.6）**：生产用**原生 `input[type=checkbox]` + `accent-color:var(--accent)`**（`dup-file:1411`、dialog `.chk:560`），属刻意的原生风格，token 正确（spec `.tog` 是 mockup 示意类）。
> - **进度条（§7.8）**：轨道用**专属 `--track` token**（每主题都定义，暗色= `--surface-3`、浅色比 surface-3 略深以提对比度），填充用 `var(--accent)`/accent 渐变 + `var(--ease-out)` 过渡。`--track` 是对 spec `var(--s3)` 的**合理精化**，非偏离。
> - **表格（§7.10）**：Web 生产不用 HTML `<table>`（用 div 列表），spec §7.10 是 Web 表格场景，此处 N/A；`th/td/tbl` 0 命中。
> - **表单（§7.11）**：初始化向导 `.setup-step label`(`--fs-sm`/`--muted`)、`.setup-creds`、`.setup-lib`(`--line`/`--panel`/`.sel` 态转 `--accent`/`--accent-soft`)、`.lib-check`(`--line-2`→`.sel` 转 `--accent`)，登录/设置输入走全局 input 规则（`--bg-soft`/`--line`/focus `--accent`）——与 §7.11 意图一致。
> 组件命名不跟随 demo 类名是预期内的（spec 那套 `.pill/.tog/.tbl/.fld` 是提案 HTML 的示意名，非强制）。

> **Android 组件级核对（2026-12-04，spec §7.19 + §10 全 12 屏）**：结论 = **沉浸式页与其余屏全部对齐，无需改代码**。
> - **沉浸式播放/图片查看器（§7.19）**：`activity_player.xml`(848 行, 纯黑视频区 `#000000` + 竖屏 16:9 + 横屏沉浸式全屏控制层 `.stage`=`videoContainer`+`PlayerView` / `.ctrls`=进度·⏮⏸⏭·时间码·音量·字幕) 与 `activity_image.xml`(116 行, 纯黑底 `#FF000000` + 顶部返回栏 `btnBack`+文件名 `tvName`+页码 `tvIndex` + `ViewPager2` 翻页 + 保存/分享/详情 + 底部双指缩放提示 + 无底部 tab) 均符合结构。spec 的 `.immersive/.stage/.ctrls/.iview/.iinfo` 是 mockup CSS 类名，Android 用惯用 id 实现**同等结构**且更符合移动端习惯（`ViewPager2` 滑动翻页优于左右箭头）。
> - **其余屏组件级 token 核对（§10）**：grep 全部 22 个 layout——**178 处主题 token**（`?attr/lInk/lSurface/lSurfaceHigh/lOutline/lText/lTextDim/lPrimary/lOnPrimary/...`）遍布 `activity_audit/crash/login/main/onboarding/vault/shares/trash` + `item_*` + `dialog_password`，**非沉浸式屏零硬编码颜色**；唯一 23 处硬编码色全在沉浸式播放器三文件（`activity_player`/`dialog_player_more`/`panel_player_sheet`）且**全为纯黑底白字 `#FFFFFF`**——正是 §7.19 要求的「沉浸式页独立于主题、纯黑白」，属**正确实现**。
>
> **总结**：spec 全量差距审计的 ⑧⑨⑩ 三项（Android 沉浸式页 / Android 其余屏组件级 / Web 组件级）经逐项核对**均已对齐，无真实缺口**。设计系统的 token 层（Web `--fs-*`/配色令牌、Android 6 主题 `l*` 属性）与组件层（表格/表单/开关/进度条/pill/沉浸式页）在双端生产代码里都已正确落地；mockup 的示意类名不要求复刻。**设计系统落地至此核对完毕**，剩余为需人工/真机的细节复检项（UI-A4 毛玻璃性能 / UI-A5 窄屏复检 / UI-A6 对比度 CI / UI-A7 对话框 TalkBack / BL-003 发版实测）。

1. **BL-003 端到端发版实测**（S）——发布链路已交付，**建议在下次正式发版时打 tag 实跑一遍 `release.ps1`** 做端到端验证（需人工确认，CI 无法覆盖）。
2. **UI-A3…UI-A10** 双端 UI 细节——按需逐项推进。
3. **OPT-02 进一步收尾（可选）**——已交付分批渲染 + 屏外跳过；若 24.5 万文件级超大库仍有卡顿，可再上「真虚拟滚动」（回收 DOM）。
4. **OPT-14 全部七步完成**——`MainActivity.kt` 2611→985 行，拆出 6 个扩展文件。
