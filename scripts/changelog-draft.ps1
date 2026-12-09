[CmdletBinding()]
param(
    [string]$SinceTag,
    [string]$OutFile,
    [string]$RepoRoot
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($RepoRoot)) { $RepoRoot = (Get-Location).Path }
$repo = [System.IO.Path]::GetFullPath($RepoRoot)
if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) { throw "Not a git repository: $repo" }

function U([string]$escaped) { return [regex]::Unescape($escaped) }
$labelServer = U '\u670d\u52a1\u7aef'
$labelAndroid = U '\u5ba2\u6237\u7aef'
$labelBoth = U '\u53cc\u7aef'
$labelTools = U '\u5de5\u5177/\u6587\u6863'
$note = U '\u8bf7\u4eba\u5de5\u786e\u8ba4\u7ec4\u4ef6/\u7248\u672c\u540e\u5f52\u5165 CHANGELOG.md\uff1b\u672a\u81ea\u52a8\u4fee\u6539\u539f\u6587\u3002'
$dateHead = U '\u65e5\u671f'
$componentHead = U '\u7ec4\u4ef6\uff08\u63a8\u65ad\uff09'
$changeHead = U '\u53d8\u66f4'
$noCommits = U '\u81ea\u6307\u5b9a tag \u4ee5\u6765\u6ca1\u6709\u63d0\u4ea4\u3002'

$tags = @(& git -C $repo tag --sort=-v:refname)
if ($tags.Count -eq 0) { throw 'No git tags found; pass -SinceTag explicitly.' }
if ([string]::IsNullOrWhiteSpace($SinceTag)) { $SinceTag = $tags[0] }
if ($tags -notcontains $SinceTag) { throw "Unknown tag: $SinceTag" }

$range = "$SinceTag..HEAD"
$raw = & git -C $repo log --no-merges --pretty=format:'%H%x1f%ad%x1f%s%x1e' --date=short $range
if ($LASTEXITCODE -ne 0) { throw "git log failed for $range" }

$rows = @()
if (-not [string]::IsNullOrWhiteSpace($raw)) {
    foreach ($record in ($raw -split [char]0x1E)) {
        if ([string]::IsNullOrWhiteSpace($record)) { continue }
        $fields = $record.Trim() -split [char]0x1F
        if ($fields.Count -lt 3) { continue }
        $hash = $fields[0]
        $date = $fields[1]
        $subject = $fields[2]

        $paths = @(& git -C $repo show --pretty=format: --name-only $hash | Where-Object { $_ -match '\S' })
        $hasServer = ($paths | Where-Object { $_ -like 'server/*' }).Count -gt 0
        $hasAndroid = ($paths | Where-Object { $_ -like 'android/*' }).Count -gt 0
        if ($hasServer -and $hasAndroid) { $component = $labelBoth }
        elseif ($hasServer) { $component = $labelServer }
        elseif ($hasAndroid) { $component = $labelAndroid }
        else { $component = $labelTools }

        $safe = $subject -replace '\|', '\|'
        $short = $hash.Substring(0, [Math]::Min(7, $hash.Length))
        $rows += "| $date | $component | $safe ($short) |"
    }
}

$lines = @()
$lines += "<!-- $note -->"
$lines += "<!-- range: $range -->"
$lines += ''
if ($rows.Count -eq 0) {
    $lines += $noCommits
} else {
    $lines += "| $dateHead | $componentHead | $changeHead |"
    $lines += '|---|---|---|'
    $lines += $rows
}

$text = ($lines -join "`n") + "`n"
if ([string]::IsNullOrWhiteSpace($OutFile)) {
    Write-Host $text
} else {
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText([System.IO.Path]::GetFullPath($OutFile), $text, $utf8NoBom)
    Write-Host ("Draft written to " + $OutFile)
}
