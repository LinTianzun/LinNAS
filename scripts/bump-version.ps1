[CmdletBinding()]
param(
    [string]$ServerVersion,
    [string]$AndroidVersion,
    [int]$AndroidCode,
    [switch]$Apply,
    [switch]$AllowDirty,
    [string]$RepoRoot
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($RepoRoot)) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
$repoRoot = [System.IO.Path]::GetFullPath($RepoRoot)

function U([string]$escaped) { return [regex]::Unescape($escaped) }
function Test-SemVer { param([string]$Value) return ($Value -match '^\d+\.\d+\.\d+$') }
function Get-RequiredFile {
    param([string]$RelativePath)
    $path = Join-Path $repoRoot $RelativePath
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing version file: $RelativePath" }
    return $path
}
function Read-Text([string]$path) { return [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8) }

$svc = U 'Windows \u670d\u52a1\u7aef'
$android = 'Android'
$androidClient = U 'Android \u5ba2\u6237\u7aef'
$parenOpen = U '\uff08'
$parenClose = U '\uff09'
$colonFull = U '\uff1a'
$commaFull = U '\uff0c'
$wei = U '\u4e3a'
$codeWord = 'versionCode'

$serverConfigPath = Get-RequiredFile 'server/config.go'
$androidBuildPath = Get-RequiredFile 'android/app/build.gradle.kts'
$serverConfig = Read-Text $serverConfigPath
$androidBuild = Read-Text $androidBuildPath

$serverMatch = [regex]::Match($serverConfig, 'const\s+Version\s*=\s*"(?<v>[^"]+)"')
if (-not $serverMatch.Success) { throw 'Cannot read current server version from server/config.go' }
$serverCurrent = $serverMatch.Groups['v'].Value
$androidNameMatch = [regex]::Match($androidBuild, 'versionName\s*=\s*"(?<v>[^"]+)"')
$androidCodeMatch = [regex]::Match($androidBuild, 'versionCode\s*=\s*(?<c>\d+)')
if (-not $androidNameMatch.Success -or -not $androidCodeMatch.Success) { throw 'Cannot read current Android version from build.gradle.kts' }
$androidCurrent = $androidNameMatch.Groups['v'].Value
$androidCodeCurrent = [int]$androidCodeMatch.Groups['c'].Value

if ([string]::IsNullOrWhiteSpace($ServerVersion) -and [string]::IsNullOrWhiteSpace($AndroidVersion) -and $AndroidCode -eq 0) { throw 'Provide ServerVersion, or AndroidVersion + AndroidCode' }
if (-not [string]::IsNullOrWhiteSpace($ServerVersion) -and -not (Test-SemVer $ServerVersion)) { throw "ServerVersion must be x.y.z (got: $ServerVersion)" }
if (([string]::IsNullOrWhiteSpace($AndroidVersion) -and $AndroidCode -ne 0) -or (-not [string]::IsNullOrWhiteSpace($AndroidVersion) -and $AndroidCode -eq 0)) { throw 'AndroidVersion and AndroidCode must be provided together' }
if (-not [string]::IsNullOrWhiteSpace($AndroidVersion)) {
    if (-not (Test-SemVer $AndroidVersion)) { throw "AndroidVersion must be x.y.z (got: $AndroidVersion)" }
    if ([version]$AndroidVersion -le [version]$androidCurrent) { throw "AndroidVersion must be > $androidCurrent (got: $AndroidVersion)" }
    if ($AndroidCode -le $androidCodeCurrent) { throw "AndroidCode must be > $androidCodeCurrent (got: $AndroidCode)" }
}
if (-not [string]::IsNullOrWhiteSpace($ServerVersion) -and [version]$ServerVersion -le [version]$serverCurrent) { throw "ServerVersion must be > $serverCurrent (got: $ServerVersion)" }

if ($Apply -and -not $AllowDirty -and (Test-Path -LiteralPath (Join-Path $repoRoot '.git'))) {
    $status = & git -C $repoRoot status --porcelain
    if ($LASTEXITCODE -ne 0) { throw 'Cannot check git working tree' }
    if ($status) { throw 'Working tree is dirty; commit first or use -AllowDirty' }
}

$edits = @()
function Add-Edit {
    param([string]$Path, [string]$Pattern, [string]$Replacement, [int]$Expected = 1)
    $script:edits += [pscustomobject]@{ Path = $Path; Pattern = $Pattern; Replacement = $Replacement; Expected = $Expected }
}

if (-not [string]::IsNullOrWhiteSpace($ServerVersion)) {
    $old = [regex]::Escape($serverCurrent)
    Add-Edit 'server/config.go' ('const(\s+)Version(\s*=\s*")' + $old + '(")') ('const${1}Version${2}' + $ServerVersion + '${3}')
    Add-Edit 'README.md' ([regex]::Escape($svc) + ' \*\*' + $old + '\*\*') "$svc **$ServerVersion**"
    Add-Edit 'README.md' ([regex]::Escape($svc + ' ') + $old) "$svc $ServerVersion"
    Add-Edit 'PLAN.md' ([regex]::Escape($svc) + ' \*\*' + $old + '\*\*') "$svc **$ServerVersion**"
    Add-Edit 'RELEASING.md' ('\| ' + [regex]::Escape($svc) + ' \| ' + $old + ' \|') "| $svc | $ServerVersion |"
    Add-Edit 'AGENTS.md' ('\| ' + [regex]::Escape($svc) + ' \| ' + $old + ' \|') "| $svc | $ServerVersion |"
    Add-Edit 'docs/DEVELOPMENT_STATUS.md' ('\| ' + [regex]::Escape($svc) + ' \| ' + $old + ' \|') "| $svc | $ServerVersion |"
}

if (-not [string]::IsNullOrWhiteSpace($AndroidVersion)) {
    $oldName = [regex]::Escape($androidCurrent)
    $oldCode = $androidCodeCurrent.ToString()
    Add-Edit 'android/app/build.gradle.kts' 'versionCode\s*=\s*\d+' "versionCode = $AndroidCode"
    Add-Edit 'android/app/build.gradle.kts' 'versionName\s*=\s*"[^"]+"' "versionName = `"$AndroidVersion`""
    Add-Edit 'README.md' ([regex]::Escape($android) + ' \*\*' + $oldName + '\*\*' + [regex]::Escape($parenOpen + $codeWord + ' ') + $oldCode + [regex]::Escape($parenClose)) "$android **$AndroidVersion**$parenOpen$codeWord $AndroidCode$parenClose"
    Add-Edit 'README.md' ([regex]::Escape($android + ' ') + $oldName + [regex]::Escape($parenOpen + $codeWord + ' ') + $oldCode + [regex]::Escape($parenClose)) "$android $AndroidVersion$parenOpen$codeWord $AndroidCode$parenClose"
    Add-Edit 'PLAN.md' ([regex]::Escape($androidClient) + ' \*\*' + $oldName + '\*\*' + [regex]::Escape($parenOpen + '`' + $codeWord + '` ') + $oldCode + [regex]::Escape($parenClose)) "$androidClient **$AndroidVersion**$parenOpen``$codeWord`` $AndroidCode$parenClose"
    Add-Edit 'RELEASING.md' ('\| ' + [regex]::Escape($androidClient) + ' \| ' + $oldName + [regex]::Escape($commaFull + '`' + $codeWord + '` ' + $wei + ' ') + $oldCode + ' \|') "| $androidClient | $AndroidVersion$commaFull``$codeWord`` $wei $AndroidCode |"
    Add-Edit 'AGENTS.md' ('\| ' + [regex]::Escape($androidClient) + ' \| ' + $oldName + [regex]::Escape($parenOpen + $codeWord + ' ') + $oldCode + [regex]::Escape($parenClose) + ' \|') "| $androidClient | $AndroidVersion$parenOpen$codeWord $AndroidCode$parenClose |"
    Add-Edit 'docs/DEVELOPMENT_STATUS.md' ('\| ' + [regex]::Escape($androidClient) + ' \| ' + $oldName + [regex]::Escape($parenOpen + $codeWord + ' ') + $oldCode + [regex]::Escape($parenClose) + ' \|') "| $androidClient | $AndroidVersion$parenOpen$codeWord $AndroidCode$parenClose |"
}

$newContents = @{}
foreach ($edit in $edits) {
    $path = Join-Path $repoRoot $edit.Path
    if (-not $newContents.ContainsKey($edit.Path)) { $newContents[$edit.Path] = Read-Text $path }
    $matches = [regex]::Matches($newContents[$edit.Path], $edit.Pattern)
    if ($matches.Count -ne $edit.Expected) { throw "Pattern $($edit.Pattern) matched $($matches.Count) times in $($edit.Path), expected $($edit.Expected); no files were written" }
    $newContents[$edit.Path] = [regex]::Replace($newContents[$edit.Path], $edit.Pattern, $edit.Replacement)
}

$verb = if ($Apply) { 'Updated' } else { 'Planned (not written)' }
Write-Host "$verb $($newContents.Count) file(s):"
foreach ($path in ($newContents.Keys | Sort-Object)) { Write-Host "  - $path" }
Write-Host "Current: server $serverCurrent / Android $androidCurrent ($androidCodeCurrent)"
Write-Host "Target:  server $(if ($ServerVersion) { $ServerVersion } else { $serverCurrent }) / Android $(if ($AndroidVersion) { $AndroidVersion } else { $androidCurrent }) ($(if ($AndroidCode -ne 0) { $AndroidCode } else { $androidCodeCurrent }))"

if ($Apply) {
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    foreach ($path in ($newContents.Keys | Sort-Object)) { [System.IO.File]::WriteAllText((Join-Path $repoRoot $path), $newContents[$path], $utf8NoBom) }
    Write-Host ''
    Write-Host 'Version declarations updated. Remaining manual steps:'
    Write-Host '  1. Add CHANGELOG.md entry and PLAN.md milestone entry.'
    Write-Host '  2. Regenerate server/rsrc_windows_*.syso if server version changed.'
    Write-Host '  3. Rebuild, run tests, then tag and release.'
}
