# 构建与发布

## 组件版本

服务端与 Android 客户端分别维护版本号：

| 组件 | 当前版本 | 版本号维护位置 |
|---|---:|---|
| Windows 服务端 | 1.9.11 | `server/config.go`（`Version`） |
| Android 客户端 | 1.8.22，`versionCode` 为 31 | `android/app/build.gradle.kts` |

发布前先更新对应组件的版本号。每次发布新的 Android APK 时，`versionCode` 必须递增。请同步更新对应组件的 README 和 `PLAN.md`；两个组件的版本号互不关联，不要根据其中一个推算另一个。

为避免漏改版本声明，可用 `scripts/bump-version.ps1` 同步配置与文档：

```powershell
# 预演（默认不写文件）：服务端升到 1.9.12、Android 升到 1.8.23/versionCode 32
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\bump-version.ps1 -ServerVersion 1.9.12 -AndroidVersion 1.8.23 -AndroidCode 32

# 确认无误后写入（要求工作区干净；否则需显式 -AllowDirty）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\bump-version.ps1 -ServerVersion 1.9.12 -AndroidVersion 1.8.23 -AndroidCode 32 -Apply
```

脚本会同步 `server/config.go`、`android/app/build.gradle.kts`、`README.md`、`PLAN.md`、`RELEASING.md`、`AGENTS.md` 与 `docs/DEVELOPMENT_STATUS.md` 的**当前版本**声明，并校验版本号必须大于现值、`versionCode` 必须递增；不会改动 CHANGELOG/PLAN 历史记录，版本资源 `rsrc_windows_*.syso` 仍需在升服务端版本后重新生成。自测：`powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-bump-version.ps1`。

发布说明草稿可从 git log 生成（默认从最近的 tag 到 HEAD，只输出草稿、不自动修改 `CHANGELOG.md`）：

```powershell
# 输出到终端预览
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\changelog-draft.ps1

# 写入草稿文件，人工确认组件/版本后再归入 CHANGELOG.md
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\changelog-draft.ps1 -OutFile .\release\CHANGELOG-draft.md

# 指定起点 tag
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\changelog-draft.ps1 -SinceTag v1.9.10
```

脚本按提交改动路径推断「服务端 / 客户端 / 双端 / 工具文档」，附短提交号；组件与版本仍需人工归类。自测：`powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-changelog-draft.ps1`。

## Windows 构建与打包

请先安装与 `server/go.mod` 兼容的 Go、JDK 17 或更高版本，以及 Android SDK 34。默认使用 Gradle Wrapper 构建 Android 客户端。

在项目根目录执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\release.ps1
```

脚本会依次：

1. 运行 `go test ./...` 和 `go vet ./...`。
2. 构建 Windows amd64 服务端程序。
3. 使用 Gradle 构建 Android debug APK。
4. 将带版本号的产物复制到 `release/`，并为每个产物生成 SHA-256 校验和文件。

`-ExecutionPolicy Bypass` 只对本次 PowerShell 进程生效，不会更改系统执行策略。默认同时构建两个组件；如需单独发布，可使用 `-ServerOnly` 或 `-AndroidOnly`。脚本默认不会覆盖同版本产物：请递增对应组件的版本号；只有确实要替换该版本的构建时，才使用 `-Overwrite`。

产物命名格式：

- 服务端：`linNas-server-<服务端版本>-windows-amd64.exe`
- Android：`linNas-<Android版本>-debug.apk`
- 两种产物都会附带同名的 `.sha256` 校验和文件。

如果 Gradle Wrapper 无法下载所需版本，可指定本机已安装的 Gradle：```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\release.ps1 -GradleCommand "C:\path\to\gradle.bat"
```

`scripts/release.ps1` 默认产出 **debug** 签名 APK（适合直接安装测试），不是正式生产签名包；正式发布请用 `-Release` 出签名包，或用下面的标签工作流。

### Web UI 源码与构建（OPT-13）

`server/ui/dist/app.js` 是内嵌产物；源码已按功能拆到 `server/ui/src/01-core.js … 13-init.js` 多个模块。修改界面后，先把模块拼接回单文件，再 `go build`（`release.ps1` 已自动执行这一步）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\build-ui.ps1
```

拼接结果与拆分前的单文件字节等价，不需要 Node / esbuild。开发时也可用 `linNas-server.exe -ui-dir server/ui/dist` 直接读磁盘，免重新构建。

## 本地一键出签名包

先配置签名（环境变量或 `android/keystore.properties`，见下节），然后：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\release.ps1 -Release
```

- 产物：`release/linNas-<Android版本>-release.apk`（R8 混淆 + release 签名）+ `.sha256`。
- 只出 Android：加 `-AndroidOnly`；只出服务端：`-ServerOnly`（`-Release` 不能与 `-ServerOnly` 同用）。
- 未配置签名时脚本会直接报错并提示两种配置方式；只做本地混淆验证可加 `-AllowDebugSigning`（产物**不可**用于正式分发）。

## 便携版自包含打包(可选)

默认的 `linNas-server-*.exe` 是纯静态单文件,但**视频转码 / 缩略图依赖外部 ffmpeg**。
服务端查找 ffmpeg 的顺序是(`server/media.go` 的 `findFFmpeg`):

1. exe 同目录的 `bin\ffmpeg.exe`(随包自带,优先);
2. 系统 `PATH`;
3. 常见安装位置(`%LOCALAPPDATA%\Programs\ffmpeg`、`C:\ffmpeg`、`C:\Program Files\ffmpeg`)。

要让**其它设备零依赖运行**,用便携打包脚本把服务端 exe 和 ffmpeg 打成一个 zip:

```powershell
# 先构建服务端(可只构建服务端)
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\release.ps1 -ServerOnly

# 打便携包:默认取 release\ 下最新的服务端 exe,ffmpeg 取本机 %LOCALAPPDATA% 那份
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bundle-portable.ps1

# 也可显式指定路径 / 输出名 / 覆盖
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bundle-portable.ps1 `
  -ServerExe .\release\linNas-server-1.9.1-windows-amd64.exe `
  -FfmpegPath "C:\path\to\ffmpeg.exe" `
  -OutZip .\release\linNas-portable.zip -Overwrite
```

产物 `linNas-portable-<版本>-windows-amd64.zip`(附 `.sha256`)解压后结构:

```
linNas-server.exe   服务端主程序
bin\ffmpeg.exe      随包携带的 ffmpeg,服务端会优先加载
README.txt          面向最终用户的使用说明
```

把整个文件夹拷到任何 Windows 10/11 x64 上都能直接运行,**目标设备无需安装 ffmpeg**。

> **Tailscale 不随包分发**。它是需要后台服务 + 登录的组网工具,只作为「远程访问」的可选依赖。
> 服务端会探测本机 Tailscale(`server/tailscale.go`),未安装时「远程访问」页会提示安装,不影响局域网内的核心功能。

## 同机运行多个实例(端口与数据目录)

默认端口固定为 `52700`(`server/config.go` 的 `DefaultPort`),数据目录默认为 exe 同目录的
`linnas-data`(可用 `LINNAS_DATA` 覆盖)。因此**同一台电脑**再启动一个实例时会因端口被占用而失败,
日志/弹窗会提示「无法监听 …: 通常表示已有一个 linNas 在运行」。

此时用两个环境变量给第二个实例一套独立的端口与数据目录即可:

```powershell
# 第二个实例:换端口 + 换数据目录,互不干扰
$env:LINNAS_PORT = "52701"
$env:LINNAS_DATA = "D:\linnas2-data"
.\linNas-server.exe
```

| 变量 | 作用 | 说明 |
|---|---|---|
| `LINNAS_PORT` | 覆盖 HTTP 监听端口 | 优先于 `config.json` 里保存的端口;非法值(非数字 / 不在 1-65535)会被忽略并在 stderr 给出警告 |
| `LINNAS_DATA` | 覆盖运行期数据目录 | 含 `config.json`、`users.json`、`index.db`、`thumbs/`、`transcode/` 等 |

> **两台不同的设备不需要任何额外配置**:IP 不同、各自绑定自己的端口,天然不冲突。
> 若希望手机端的发现列表里能区分两台,给它们设置不同的服务器名称(设置页的 `serverName`)即可。

## Android release 签名

release 构建启用 R8 混淆（`isMinifyEnabled = true`，`isShrinkResources = false`），签名密钥从**环境变量**或 `android/keystore.properties`（已加入 `.gitignore`）读取：

| 变量 / 键 | 说明 |
|---|---|
| `LINNAS_KEYSTORE_FILE` / `storeFile` | keystore 文件路径 |
| `LINNAS_KEYSTORE_PASSWORD` / `storePassword` | keystore 口令 |
| `LINNAS_KEY_ALIAS` / `keyAlias` | 密钥别名 |
| `LINNAS_KEY_PASSWORD` / `keyPassword` | 密钥口令 |

本地构建：

```powershell
$env:LINNAS_KEYSTORE_FILE = "C:\keys\linnas-release.jks"
$env:LINNAS_KEYSTORE_PASSWORD = "..."
$env:LINNAS_KEY_ALIAS = "linnas"
$env:LINNAS_KEY_PASSWORD = "..."
cd android
.\gradlew.bat --no-daemon :app:assembleRelease
```

产物：`android/app/build/outputs/apk/release/app-release.apk`。

> 未配置密钥时，release 构建会回退 **debug 签名**，仅用于本地验证 R8 / 可构建性，**不可作为正式发布包**。

## 标签发布（GitHub Actions）

推送 `v*` 标签会触发 [.github/workflows/release.yml](.github/workflows/release.yml)：

1. 读取服务端 / Android 版本号；
2. `go test` / `go vet` 并构建服务端 exe；
3. 用 `LINNAS_KEYSTORE_BASE64` 还原 keystore，跑 Android 单测与 `assembleRelease`；
4. 生成 `.sha256`，创建 GitHub Release 并附两个产物。

需要在仓库 Secrets 配置：`LINNAS_KEYSTORE_BASE64`（keystore 的 Base64）、`LINNAS_KEYSTORE_PASSWORD`、`LINNAS_KEY_ALIAS`、`LINNAS_KEY_PASSWORD`。缺任意一个都会失败，避免误发未签名包。

```powershell
# 生成 keystore 的 Base64
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\keys\linnas-release.jks")) | Set-Clipboard

git tag v1.8.12
git push origin v1.8.12
```

## 验证与分发

- 确认服务端启动信息或 `/api/health` 返回预期版本。
- 在测试设备上安装 APK，确认能连接服务端并完成登录。
- GitHub Actions 会运行 Go 测试、`go test -race`、`go vet`、Windows 服务端构建及 Android debug 构建；发布前仍需在目标 Windows 环境做一次手动启动与 WebDAV 客户端验证。
- 对照产物与校验和文件，例如：

  ```powershell
  Get-FileHash .\release\linNas-server-1.8.4-windows-amd64.exe -Algorithm SHA256
  Get-Content .\release\linNas-server-1.8.4-windows-amd64.exe.sha256
  ```

- 替换现有服务端前，先停止服务并备份 `linnas-data`。保留历史版本产物；不同内容不要复用同一个版本号。
- 在对应 README 和 `PLAN.md` 中记录用户可见的改动，以及兼容性或迁移说明。

服务端与 Android 客户端可以分别发布。因此，`release/` 中某个组件的最新产物不一定与另一组件同时发布。
