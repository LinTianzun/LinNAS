$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$script = Join-Path $PSScriptRoot 'bump-version.ps1'
$root = Join-Path ([System.IO.Path]::GetTempPath()) ('linnas-bump-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $root

$files = @('server/config.go', 'android/app/build.gradle.kts', 'README.md', 'PLAN.md', 'RELEASING.md', 'AGENTS.md', 'docs/DEVELOPMENT_STATUS.md')
foreach ($f in $files) {
    $p = Join-Path $root $f
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $p) -Force
    Copy-Item (Join-Path $repo $f) $p
}

function Get-TestText([string]$rel) { return [System.IO.File]::ReadAllText((Join-Path $root $rel), [System.Text.Encoding]::UTF8) }
function Assert($cond, [string]$msg) { if (-not $cond) { throw $msg } }

$failed = $false
try { & $script -RepoRoot $root -Apply } catch { $failed = $true }
Assert $failed 'empty request should fail'

$failed = $false
try { & $script -RepoRoot $root -ServerVersion '1.9.11' -Apply } catch { $failed = $true }
Assert $failed 'same server version should fail'

$failed = $false
try { & $script -RepoRoot $root -AndroidVersion '1.8.23' -Apply } catch { $failed = $true }
Assert $failed 'Android version without code should fail'

$before = Get-TestText 'server/config.go'
$null = & $script -RepoRoot $root -ServerVersion '1.9.12' -AndroidVersion '1.8.23' -AndroidCode 32
$after = Get-TestText 'server/config.go'
Assert ($after -eq $before) 'dry-run must not write'

$null = & $script -RepoRoot $root -ServerVersion '1.9.12' -AndroidVersion '1.8.23' -AndroidCode 32 -Apply
Assert ((Get-TestText 'server/config.go') -match 'const Version\s*=\s*"1\.9\.12"') 'config.go not updated'
$build = Get-TestText 'android/app/build.gradle.kts'
Assert ($build -match 'versionCode\s*=\s*32') 'build.gradle.kts code not updated'
Assert ($build -match 'versionName\s*=\s*"1\.8\.23"') 'build.gradle.kts name not updated'

$planText = Get-TestText 'PLAN.md'
Assert ($planText.Contains([regex]::Unescape('Windows \u670d\u52a1\u7aef **1.9.12**'))) 'PLAN.md current version line not updated'
foreach ($f in @('README.md', 'RELEASING.md', 'AGENTS.md', 'docs/DEVELOPMENT_STATUS.md')) {
    $text = Get-TestText $f
    Assert ($text -match '1\.9\.12') "$f missing new server version"
    Assert ($text -match '1\.8\.23') "$f missing new Android version"
}

Remove-Item -Recurse -Force $root
Write-Host 'bump-version script tests passed.'
