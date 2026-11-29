# build-ui.ps1 - concatenate server/ui/src/*.js (sorted by name) into server/ui/dist/app.js
#
# OPT-13 (zero-dependency conservative option): the Web UI used to be one 285KB app.js.
# It is now split into server/ui/src/01-core.js ... 13-init.js and concatenated back into
# a single dist/app.js at build time. Output is byte-identical to the old single file, so
# Go still embeds it via //go:embed ui and there is no Node/esbuild dependency.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-ui.ps1
#
# Workflow: edit modules under server/ui/src/, run this script, then go build (re-embed).
# Dev mode `-ui-dir server/ui/dist` still reads files from disk without rebuilding.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'server\ui\src'
$out = Join-Path $root 'server\ui\dist\app.js'

if (-not (Test-Path $src)) { throw "source dir not found: $src" }
$files = Get-ChildItem -Path $src -Filter *.js | Sort-Object Name
if ($files.Count -eq 0) { throw "no .js modules in: $src" }

$sb = New-Object System.Text.StringBuilder
foreach ($f in $files) {
    [void]$sb.Append([System.IO.File]::ReadAllText($f.FullName))
}
# UTF-8 without BOM
$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($out, $sb.ToString(), $enc)

Write-Host ("concatenated {0} modules -> {1} ({2} bytes)" -f $files.Count, $out, (Get-Item $out).Length)
