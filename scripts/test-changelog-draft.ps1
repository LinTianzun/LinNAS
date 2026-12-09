$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'changelog-draft.ps1'
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('linnas-changelog-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $tmp
$null = & git -C $tmp init -q
$null = & git -C $tmp -c user.name=test -c user.email=test@example.com commit --allow-empty -q -m 'initial'
$null = & git -C $tmp tag v0.0.1

$null = New-Item -ItemType Directory -Path (Join-Path $tmp 'server')
[System.IO.File]::WriteAllText((Join-Path $tmp 'server\config.go'), "package main`n")
$null = & git -C $tmp add server/config.go
$null = & git -C $tmp -c user.name=test -c user.email=test@example.com commit -q -m 'fix: server bug'

$null = New-Item -ItemType Directory -Path (Join-Path $tmp 'android\app')
[System.IO.File]::WriteAllText((Join-Path $tmp 'android\app\build.gradle.kts'), "versionCode = 1`n")
$null = & git -C $tmp add android/app/build.gradle.kts
$null = & git -C $tmp -c user.name=test -c user.email=test@example.com commit -q -m 'feat: android screen'

$draftPath = Join-Path $tmp 'draft.md'
$null = & $script -RepoRoot $tmp -OutFile $draftPath
$draft = [System.IO.File]::ReadAllText($draftPath, [System.Text.Encoding]::UTF8)

function Assert($cond, [string]$msg) { if (-not $cond) { throw $msg } }
Assert ($draft.Contains('fix: server bug')) 'missing first commit'
Assert ($draft.Contains('feat: android screen')) 'missing second commit'
Assert (-not $draft.Contains('initial')) 'commit before tag leaked into draft'
Assert ($draft.Contains([regex]::Unescape('\u670d\u52a1\u7aef'))) 'missing server label'
Assert ($draft.Contains([regex]::Unescape('\u5ba2\u6237\u7aef'))) 'missing Android label'
Assert ($draft.Contains('v0.0.1..HEAD')) 'missing range comment'

$null = & git -C $tmp tag v0.0.2
$emptyPath = Join-Path $tmp 'empty.md'
$null = & $script -RepoRoot $tmp -OutFile $emptyPath
$empty = [System.IO.File]::ReadAllText($emptyPath, [System.Text.Encoding]::UTF8)
Assert ($empty.Contains([regex]::Unescape('\u6ca1\u6709\u63d0\u4ea4'))) 'expected no-commits note'

# Unknown tag should fail before writing.
$failed = $false
try { & $script -RepoRoot $tmp -SinceTag 'v9.9.9' -OutFile (Join-Path $tmp 'bad.md') } catch { $failed = $true }
Assert $failed 'unknown tag should fail'

Remove-Item -Recurse -Force $tmp
Write-Host 'changelog-draft script tests passed.'
