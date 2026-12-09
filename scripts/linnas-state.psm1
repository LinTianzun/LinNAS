# linnas-state.psm1 — linNas 持久化状态清单单一来源。
#
# 备份(backup-data.ps1)与恢复(restore-data.ps1)都从这里获取「哪些文件属于需要备份的持久化状态」,
# 避免两份脚本各自维护一份白名单而逐渐漂移(历史上就因为只加服务端代码、没同步脚本,
# 漏掉了 1.8.x/1.9.x 新增的 sessions/lockouts/alerts/patrol/playback/organize 等状态文件)。
#
# 说明:
#   - 这里只列「重启后仍需保留」的状态:账号/会话/配置/审计/保险箱/索引库/告警/巡检/播放进度/整理规则与作业历史。
#   - 旋转日志(linnas.log / err.log / out.log 等)与缓存目录(thumbs/ transcode/)是可再生的诊断/缓存数据,不在此列。
#   - audit.log.1/.2/.3 是操作审计的历史分段(服务端按大小轮转),与 audit.log 一样属于需保留的审计记录。

# 当前备份清单格式版本。
# v3: 新增审计日志轮转分段 audit.log.1/.2/.3(restore-data.ps1 需同步支持 v3)。
$script:StateManifestVersion = 3

# 位于数据目录根层的持久化文件(文件名,不含子目录)。
$script:PersistentFiles = @(
    "config.json",
    "users.json",
    "shares.json",
    "sessions.json",
    "lockouts.json",
    "audit.log",
    "audit.log.1",
    "audit.log.2",
    "audit.log.3",
    "vault.json",
    "alerts.json",
    "patrol.json",
    "playback.json",
    "organize.json",
    "index.db",
    "index.db-wal",
    "index.db-shm"
)

# 位于数据目录子目录中的持久化文件(相对数据目录的路径)。用通配符表达一类文件。
#   organize/jobs.json            —— 自动整理作业历史
#   organize/journal-*.jsonl      —— 自动整理作业的逐条 journal
$script:PersistentSubdirPatterns = @(
    @{ Dir = "organize"; Pattern = "jobs.json" },
    @{ Dir = "organize"; Pattern = "journal-*.jsonl" }
)

# Get-StateManifestVersion 返回当前清单格式版本。
function Get-StateManifestVersion {
    return $script:StateManifestVersion
}

# Get-PersistentFiles 返回数据目录根层的持久化文件名数组。
function Get-PersistentFiles {
    return $script:PersistentFiles
}

# Get-PersistentSubdirPatterns 返回子目录持久化文件的通配符规则数组( @{Dir;Pattern} )。
function Get-PersistentSubdirPatterns {
    return $script:PersistentSubdirPatterns
}

# Resolve-AllowedBackupFiles 返回恢复时允许出现的相对路径白名单(已展开子目录通配符需在运行期比对,
# 故这里返回「根层文件 + 子目录通配」的原始定义,由调用方结合通配匹配判断)。
function Get-AllowedBackupSpecs {
    return @{
        RootFiles       = $script:PersistentFiles
        SubdirPatterns  = $script:PersistentSubdirPatterns
        ManifestVersion = $script:StateManifestVersion
    }
}

# Test-AllowedBackupPath 判断某个相对路径是否属于允许备份/恢复的持久化文件。
#   $relativePath —— 相对数据目录的路径(可含 / 或 \,不带 .. 与盘符)。
function Test-AllowedBackupPath {
    param([string]$RelativePath)
    $normalized = $RelativePath.Replace('/', '\')
    if ($normalized -in $script:PersistentFiles) {
        return $true
    }
    foreach ($spec in $script:PersistentSubdirPatterns) {
        $full = Join-Path $spec.Dir $spec.Pattern
        # 用通配符匹配(如 organize\journal-*.jsonl)
        if ($normalized -like $full) {
            return $true
        }
    }
    return $false
}

Export-ModuleMember -Function @(
    "Get-StateManifestVersion",
    "Get-PersistentFiles",
    "Get-PersistentSubdirPatterns",
    "Get-AllowedBackupSpecs",
    "Test-AllowedBackupPath"
)