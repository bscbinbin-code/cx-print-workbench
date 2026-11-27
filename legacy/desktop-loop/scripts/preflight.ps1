# Read-only preflight: installer hash, Bambuddy service and desktop shortcut.
# Does not download, install, print, or write credentials.
param(
    [string]$Installer,
    [string]$DesktopDirectory = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Continue'
$script:failed = $false

function Report {
    param(
        [string]$Name,
        [bool]$Ok,
        [string]$Detail
    )
    if ($Ok) {
        Write-Host ("通过  {0}  {1}" -f $Name, $Detail)
    } else {
        Write-Host ("缺失  {0}  {1}" -f $Name, $Detail)
        $script:failed = $true
    }
}

$repoRoot = Join-Path $PSScriptRoot '../../..'
$pinFile = Join-Path $repoRoot 'docs\pinned-bambuddy.md'
if (-not (Test-Path -LiteralPath $pinFile)) {
    Write-Host '缺失  版本钉  找不到 docs/pinned-bambuddy.md'
    exit 1
}

$pinText = [System.IO.File]::ReadAllText($pinFile)
$expected = $null
foreach ($line in ($pinText -split "`r?`n")) {
    if ($line -match 'SHA256\s*\|\s*`([0-9a-fA-F]{64})`') {
        $expected = $Matches[1].ToLowerInvariant()
        break
    }
}
$pinVersion = [regex]::Match($pinText, '(?m)^\| 标签 \| `v([0-9.]+)` \|\r?$')
if (-not $pinVersion.Success -or -not $expected) {
    Write-Host '缺失  版本钉  找不到版本或 SHA256'
    exit 1
}
$version = $pinVersion.Groups[1].Value

if ([string]::IsNullOrWhiteSpace($Installer)) {
    Report -Name '安装包' -Ok $false -Detail '未提供 -Installer，不查找、不下载'
} elseif (-not (Test-Path -LiteralPath $Installer -PathType Leaf)) {
    Report -Name '安装包' -Ok $false -Detail ("文件不存在 {0}" -f $Installer)
} else {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Installer -ErrorAction Stop).Hash.ToLowerInvariant()
    if ($hash -eq $expected) {
        Report -Name '安装包' -Ok $true -Detail 'SHA256 与 pinned-bambuddy.md 一致'
    } else {
        Report -Name '安装包' -Ok $false -Detail ("哈希不符 得到 {0} 期望 {1}" -f $hash, $expected)
    }
}

try {
    $api = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/openapi.json' -TimeoutSec 3 -ErrorAction Stop
    $matchesVersion = $api.info.title -eq 'Bambuddy' -and $api.info.version -eq $version
    Report -Name 'Bambuddy 服务' -Ok $matchesVersion -Detail ("{0} {1}，预期 Bambuddy {2}" -f $api.info.title, $api.info.version, $version)
} catch {
    Report -Name 'Bambuddy 服务' -Ok $false -Detail '无法读取本机 Bambuddy API'
}

if ([string]::IsNullOrWhiteSpace($DesktopDirectory)) {
    Report -Name '桌面快捷方式' -Ok $false -Detail '找不到当前用户桌面目录'
} else {
    $shortcut = Join-Path $DesktopDirectory 'Bambuddy.url'
    $validShortcut = (Test-Path -LiteralPath $shortcut -PathType Leaf) -and
        ((Get-Content -Raw -LiteralPath $shortcut) -match '(?m)^URL=http://localhost:8000/?\r?$')
    Report -Name '桌面快捷方式' -Ok $validShortcut -Detail $shortcut
}

if ($script:failed) {
    exit 1
}
exit 0
