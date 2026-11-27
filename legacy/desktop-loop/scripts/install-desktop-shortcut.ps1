param(
    [string]$DesktopDirectory = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($DesktopDirectory) -or
    -not (Test-Path -LiteralPath $DesktopDirectory -PathType Container)) {
    throw 'Desktop directory not found.'
}
$source = Join-Path $PSScriptRoot '../field/bambuddy.url'
$destination = Join-Path $DesktopDirectory 'Bambuddy.url'
$shortcutContents = Get-Content -Raw -LiteralPath $source
if (Test-Path -LiteralPath $destination) {
    if ((Test-Path -LiteralPath $destination -PathType Leaf) -and
        ((Get-Content -Raw -LiteralPath $destination) -match '(?m)^URL=http://localhost:8000/?\r?$')) {
        Write-Host "Already installed: $destination"
        exit 0
    }
    throw "A different shortcut already exists at $destination. Rename it before installing."
}
New-Item -ItemType File -Path $destination -Value $shortcutContents | Out-Null
Write-Host "Installed: $destination"
Write-Host 'Double-click it to open Bambuddy at http://localhost:8000/'
