<div align="center">

<img src="docs/brand/logo.jpg" alt="LinNAS" width="160">

# LinNAS

**局域网里的私人云盘 —— 文件存在自己的硬盘上，不租任何人的云**

Windows 服务端 **1.9.11** · Android **1.8.22**（versionCode 31）

![Go](https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white)
![Kotlin](https://img.shields.io/badge/Kotlin-Media3-7F52FF?logo=kotlin&logoColor=white)
![Android](https://img.shields.io/badge/Android-7.0%2B-3DDC84?logo=android&logoColor=white)
![WebDAV](https://img.shields.io/badge/WebDAV-Client%20ready-2b6cb0)

</div>

<img src="shots/overview-redesign-phase1.png" alt="LinNAS Web 总览仪表盘" width="960">

## 这是什么

一台 Windows PC 挂上外置硬盘，跑一个**单文件 Go 服务端**，就得到一台「家里的 NAS」：

- 手机（Android）与浏览器在同一 WiFi 下，像云盘一样**上传 / 浏览 / 下载**，视频**边下边播**；
- 出门在外用 **Tailscale** 远程访问 —— 不需要公网 IP，也不做端口映射；
- 数据、索引、密钥全部留在自己机器上：**没有第三方云，也没有被上传的隐私**。

手机扫码即可配对（mDNS 自动发现，免手输 IP）。方案与里程碑见 [PLAN.md](PLAN.md)，版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 一眼看懂

### 📁 文件与存储

- **多存储库**：把任意磁盘目录挂成一个库（`/libN/…` 虚拟路径统一寻址），按存储库控制可见性与排除
- **分块上传 + 断点续传**：16 MiB 大分块，失败只重传该块，SHA256 校验落盘
- **回收站**：删除先入站，可设保留天数自动清理；重复文件/大文件清理必须人工确认
- **WebDAV**：按存储库挂载，兼容各类桌面客户端，权限继承账号与存储库设置

### 🎬 媒体与播放

- **在线播放**：Range 流式（206）、拖动即播；AVI/RMVB/FLV 等老格式 ffmpeg **边转边发**（支持 NVENC/QSV/AMF 硬件转码）
- **播放进度跨设备续播**：电视上没看完，手机打开接着放
- **媒体库**：SQLite 索引（增量更新 + 定时自动对账资源管理器等外部改动）、缩略图抽帧、全局搜索、文件夹分组
- **内容搜索与自动整理**：txt/md/csv/json/xml/html/srt 直读 + docx/xlsx/pptx 抽取；整理规则「预览 → 执行 → 日志 → 一键撤销」，全程不删文件
- **在线音乐播放器**：渐变唱片界面、播放列表、三态播放模式、睡眠定时
- **Android B 站式播放器**：横竖屏、选集抽屉、手势、倍速、字幕、睡眠定时、离线缓存

### 🔒 安全与多用户

- 角色 `admin / user / viewer`，登录防爆破（连续失败锁定）、活跃会话查看与吊销、操作日志审计
- **分享链接**：可设密码、有效期、下载次数、一次性链接，支持批量撤销
- **隐私保险箱**：`.lvault` 分块 AES-256-GCM 静态加密，文件名也加密；无密码即无明文
- 传输与管理接口逐个授权守卫；静态资源 ETag/Gzip，日志与仓库不落敏感值

### 🤝 分享 · 对话 · 收集

- **对话空间**：Web ↔ Android 收发文字与文件，离线不丢（游标补齐 + 幂等重试），可在网页发起「分享到 LinNas」
- **上传收集箱**：生成令牌链接让访客只传不看，有效期 / 大小 / 类型限制，管理员审核后入正式库
- **通知中心**：服务端任务与告警推送到双端；首次启动带引导向导

### 🧰 运维与自动化

- **存储空间分析**：库占用概览、容量趋势、磁盘健康、大文件 Top N、重复文件候选（抽样哈希判定）、校验巡检
- **异地备份**：定时 tar.gz 归档 + 可选加密、状态 / 校验 / 恢复，失败告警
- **相册自动备份**：Android WorkManager 增量备份，按账号持久化偏好
- **网络唤醒（WoL）**：记录主机 MAC，一键发送唤醒包
- **系统分享入口**：手机任何 App「分享到 LinNas」直接入库

## 界面预览

**Web 端** — 深墨绿 + 琥珀设计系统，深浅主题各 5 套

<table>
  <tr>
    <td align="center"><img src="shots/overview-redesign-phase1.png" width="430" alt="总览仪表盘"><br><sub>总览仪表盘</sub></td>
    <td align="center"><img src="shots/v1.8.1-storage-health.png" width="430" alt="存储空间与磁盘健康"><br><sub>存储空间 · 磁盘健康</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="shots/v1.8.1-music.png" width="860" alt="在线音乐播放器"><br><sub>在线音乐播放器</sub></td>
  </tr>
</table>

**Android 端** — Kotlin + Media3，扫码配对即用

<table>
  <tr>
    <td align="center"><img src="shots/phone-1-home.png" width="240" alt="存储库"><br><sub>存储库</sub></td>
    <td align="center"><img src="shots/phone-2-browse.png" width="240" alt="文件浏览"><br><sub>文件浏览</sub></td>
    <td align="center"><img src="shots/phone-3-play.png" width="240" alt="横屏播放"><br><sub>横屏播放</sub></td>
  </tr>
</table>

<p align="center">
  <img src="shots/theme-4screens.png" width="880" alt="多主题"><br>
  <sub>多主题（墨蓝 / 墨绿 / 琥珀 / 纯黑 …，另有浅色系列）</sub>
</p>

## 系统组成

| 模块 | 技术栈 | 职责 |
|---|---|---|
| **Windows 服务端** | Go 标准库 `net/http`，`modernc.org/sqlite`（纯 Go 无 CGO），单文件 exe，Web UI 内嵌 | 文件 API、WebDAV、Range 流式播放、分块上传、媒体索引、ffmpeg 按需转码、存储分析、对话空间、收集箱、异地备份、分享与审计 |
| **Android 客户端** | Kotlin + Media3/ExoPlayer + OkHttp，minSdk 24 | 局域网发现与扫码配对、浏览/上传/下载、内置播放器与图片浏览器、离线缓存、统一传输中心、相册备份、生物识别、应用内更新 |
| **Web 管理端** | 原生 JS + CSS（无框架，16 模块构建后嵌入 exe） | 总览仪表盘、文件管理、媒体库、音乐、存储分析、设置与全部管理功能 |

## 快速开始

**服务端（Windows）**

```bat
cd server
go build -o linNas-server.exe .
.\linNas-server.exe
```

也可直接运行 `server/启动linNas.bat` 一键启动并自动打开浏览器（默认端口 52700）。详见 [server/README.md](server/README.md)。

**Android**

用 Android Studio / Gradle 打开 `android/` 构建，或直接安装 `release/` 下的 APK；打开后扫码即可连上服务端。详见 [android/README.md](android/README.md)。

## 目录结构

```
server/     Go 服务端 + 内嵌 Web UI（单文件 exe）
android/    Android 客户端（Kotlin + Media3，Gradle 工程）
docs/       架构 / 状态 / 历史文档
shots/      各版本界面预览截图
scripts/    发布与数据备份 PowerShell 脚本
release/    构建产物（APK / 服务端 exe，已忽略）
```

## 文档

| 文档 | 内容 |
|---|---|
| [PLAN.md](PLAN.md) | 方案、里程碑与历史 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更日志（双端） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构说明 |
| [docs/DEVELOPMENT_STATUS.md](docs/DEVELOPMENT_STATUS.md) | 当前开发进度 |
| [docs/ROADMAP_BACKLOG.md](docs/ROADMAP_BACKLOG.md) | 待办清单与验收标准 |
| [docs/FEATURE_ROADMAP.md](docs/FEATURE_ROADMAP.md) | 后续功能候选 |
| [RELEASING.md](RELEASING.md) | Windows 构建、校验与发布流程 |
| [DATA_BACKUP.md](DATA_BACKUP.md) | 应用数据备份与恢复 |
| [ANDROID_TESTING.md](ANDROID_TESTING.md) | Android 测试与真机验收 |
| [AGENTS.md](AGENTS.md) | AI / 协作开发约定 |

## 当前状态

- **Windows 服务端 1.9.11**：文件管理与多存储库、媒体索引（增量 + 自动对账）、流式播放与硬件转码、存储空间分析（趋势 / 磁盘健康 / 大文件 / 重复候选 / 校验巡检）、正文内容搜索与自动整理、隐私保险箱、对话空间、收集箱、异地备份、通知中心与首次启动向导、分享增强、WebDAV、WoL、Tailscale 远程访问、在线音乐播放器、Zip 打包下载与归档安全解压。
- **Android 1.8.22（versionCode 31）**：扫码配对与局域网发现、文件/媒体/传输/设置多页、B 站式播放器与图片浏览器、统一传输中心（暂停/续传/重试）、相册自动备份、保险箱与回收站、对话空间、多套深浅主题、生物识别、应用内更新。
- **仍未实现**：国际化（多语言）等候选项，优先级与验收标准见 [docs/ROADMAP_BACKLOG.md](docs/ROADMAP_BACKLOG.md) 与 [docs/FEATURE_ROADMAP.md](docs/FEATURE_ROADMAP.md)。
