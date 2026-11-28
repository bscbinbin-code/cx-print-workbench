[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$PrepareOnly,
    [string]$StudioPath
)

$ErrorActionPreference = 'Stop'
$env:PSModulePath = (Join-Path $PSHOME 'Modules') + [IO.Path]::PathSeparator + $env:PSModulePath
$repo = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $repo '.cxprint-runtime'
$envFile = Join-Path $repo '.env'
$nodeFolder = 'node-v24.22.3-win-x64'
$nodeHome = Join-Path $runtime $nodeFolder

function Find-Node {
    $pathNode = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    foreach ($candidate in @($pathNode, (Join-Path $nodeHome 'node.exe'))) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            $version = & $candidate --version
            if ($LASTEXITCODE -eq 0 -and $version -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24 -and
                (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $candidate) 'npm.cmd') -PathType Leaf)) {
                return $candidate
            }
        }
    }
}

function Find-Studio([string]$Node) {
    if ($StudioPath) {
        if (-not (Test-Path -LiteralPath $StudioPath -PathType Leaf) -or (Split-Path -Leaf $StudioPath) -ine 'bambu-studio.exe') {
            throw '-StudioPath must point to an existing bambu-studio.exe.'
        }
        return (Resolve-Path -LiteralPath $StudioPath).Path
    }
    if ($Node) {
        $configured = & $Node '--env-file-if-exists=.env' '-p' 'process.env.CXPRINT_SLICER || String()'
        if ($LASTEXITCODE -ne 0) { throw 'Unable to read the workbench .env.' }
        if ($configured -and (Test-Path -LiteralPath $configured -PathType Leaf) -and
            (Split-Path -Leaf $configured) -ieq 'bambu-studio.exe') {
            return (Resolve-Path -LiteralPath $configured).Path
        }
    }
    $roots = @($env:ProgramFiles, $env:LOCALAPPDATA, (Join-Path $env:LOCALAPPDATA 'Programs'))
    $registryPaths = @(
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Bambu Studio',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Bambu Studio',
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Bambu Studio'
    )
    $candidates = @(foreach ($key in $registryPaths) {
        $entry = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($entry.InstallLocation) { Join-Path $entry.InstallLocation 'bambu-studio.exe' }
        if ($entry.DisplayIcon) {
            $icon = ($entry.DisplayIcon -replace ',\s*\d+\s*$', '').Trim('"')
            if ((Split-Path -Leaf $icon) -ieq 'bambu-studio.exe') { $icon }
        }
    })
    foreach ($base in $roots) { $candidates += Join-Path $base 'Bambu Studio\bambu-studio.exe' }
    $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}

function Find-Connect {
    $handler = Get-Item -LiteralPath 'Registry::HKEY_CLASSES_ROOT\bambu-connect\shell\open\command' -ErrorAction SilentlyContinue
    if (-not $handler) { return }
    $command = [Environment]::ExpandEnvironmentVariables([string]$handler.GetValue(''))
    if ($command -match '^\s*"([^"\r\n]+\.exe)"' -or $command -match '^\s*([^"\r\n]+?\.exe)(?:\s|$)') {
        $executable = $Matches[1]
        if ((Split-Path -Leaf $executable) -ieq 'Bambu Connect.exe' -and (Test-Path -LiteralPath $executable -PathType Leaf)) {
            return $executable
        }
    }
}

function Get-CheckedDownload([string]$Uri, [string]$Destination, [string]$Sha256) {
    if (-not (Test-Path -LiteralPath $Destination -PathType Leaf)) {
        $ProgressPreference = 'SilentlyContinue'
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Destination -TimeoutSec 600
        } catch {
            if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination -Force }
            throw
        }
    }
    if ((Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ine $Sha256) {
        Remove-Item -LiteralPath $Destination -Force
        throw "Download checksum mismatch for $Uri. Run setup again to download a fresh copy."
    }
}

function Install-BambuApp([string]$Name, [string]$Uri, [string]$Sha256) {
    $installer = Join-Path $runtime ([IO.Path]::GetFileName(([Uri]$Uri).AbsolutePath))
    Write-Host "Downloading and opening the official $Name installer. Complete the vendor window to continue."
    Get-CheckedDownload $Uri $installer $Sha256
    $process = Start-Process -FilePath $installer -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        throw "$Name installer exited with code $($process.ExitCode). Re-run setup in an interactive Windows desktop session or run the installer directly: $installer"
    }
}

function Save-StudioSetting([string]$Path) {
    $settings = if (Test-Path -LiteralPath $envFile) {
        [IO.File]::ReadAllLines($envFile)
    } else {
        [IO.File]::ReadAllLines((Join-Path $repo '.env.example'))
    }
    $settings = @($settings | Where-Object { $_ -notmatch '^\s*(?:export\s+)?CXPRINT_SLICER\s*=' })
    $setting = 'CXPRINT_SLICER="' + ($Path -replace '\\', '/') + '"'
    [IO.File]::WriteAllLines($envFile, [string[]]($settings + $setting), (New-Object Text.UTF8Encoding($false)))
}

Push-Location -LiteralPath $repo
try {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or -not [Environment]::Is64BitOperatingSystem -or
        ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64')) {
        throw 'This installer supports Windows x64. See docs/quickstart.md.'
    }
    $node = Find-Node
    $studio = Find-Studio $node
    $connect = Find-Connect
    $lockHash = (Get-FileHash -LiteralPath (Join-Path $repo 'package-lock.json') -Algorithm SHA256).Hash
    $dependencyStamp = Join-Path $runtime 'dependencies.sha256'
    $requiredModules = @(
        'node_modules\mqtt\package.json',
        'node_modules\basic-ftp\package.json',
        'node_modules\bambu-printer-mcp\package.json',
        'node_modules\@modelcontextprotocol\sdk\package.json'
    )
    $allModulesPresent = ($requiredModules | Where-Object { -not (Test-Path -LiteralPath (Join-Path $repo $_) -PathType Leaf) }).Count -eq 0
    $stampMatches = (-not (Test-Path -LiteralPath $dependencyStamp -PathType Leaf)) -or
        ((Get-Content -LiteralPath $dependencyStamp -Raw).Trim() -eq $lockHash)
    $dependenciesReady = $allModulesPresent -and $stampMatches

    if ($CheckOnly) {
        [ordered]@{
            nodeReady = [bool]$node
            studioReady = [bool]$studio
            connectProtocolReady = [bool]$connect
            dependenciesReady = [bool]$dependenciesReady
        } | ConvertTo-Json -Compress
        if ($node -and $studio -and $connect -and $dependenciesReady) { exit 0 }
        exit 2
    }

    New-Item -ItemType Directory -Path $runtime -Force | Out-Null
    if (-not $node) {
        $archive = Join-Path $runtime "$nodeFolder.zip"
        Write-Host 'Preparing a project-local Node.js runtime.'
        Get-CheckedDownload "https://nodejs.org/dist/v24.22.3/$nodeFolder.zip" $archive 'E612AF99F626AB415EA225AF6BCE5C971FEB448CB5CAE250BB1C3FA50C5F7D9F'
        Expand-Archive -LiteralPath $archive -DestinationPath $runtime -Force
        $node = Find-Node
        if (-not $node) { throw 'The downloaded Node.js runtime did not start.' }
    }
    $env:Path = (Split-Path -Parent $node) + [IO.Path]::PathSeparator + $env:Path
    $studio = Find-Studio $node
    if (-not $studio) {
        Install-BambuApp 'Bambu Studio' 'https://github.com/bambulab/BambuStudio/releases/download/v02.08.02.61/Bambu_Studio_win-v02.08.02.61-20260820225108.exe' '8AF94A386689F265D22FD420C6D9BC72D3DA872CC2C28D025EEF4DD6CD614823'
        $studio = Find-Studio $node
        if (-not $studio) { throw 'Bambu Studio was not detected. Run setup again with -StudioPath for a custom installation.' }
    }
    if (-not $connect) {
        Install-BambuApp 'Bambu Connect' 'https://public-cdn.bblmw.com/upgrade/bambu-connect/updates/versions/2.6.0-beta.0/bambu-connect-v2.6.0-beta.0-win32-x64.exe' '5B5A1B815E85B04182CAC86EA0B7F7DB585BAFDF873D514633305FB3A93466F9'
        $connect = Find-Connect
        if (-not $connect) { throw 'The bambu-connect URI handler is missing. Open or repair the official Bambu Connect app and rerun setup.' }
    }
    $existingStudio = & $node '--env-file-if-exists=.env' '-p' 'process.env.CXPRINT_SLICER || String()'
    if ($LASTEXITCODE -ne 0) { throw 'Unable to read the workbench .env.' }
    if ($StudioPath -or -not (Test-Path -LiteralPath $envFile) -or -not $existingStudio -or
        -not (Test-Path -LiteralPath $existingStudio -PathType Leaf) -or (Split-Path -Leaf $existingStudio) -ine 'bambu-studio.exe') {
        Save-StudioSetting $studio
    }
    $env:CXPRINT_SLICER = $studio
    $env:CXPRINT_CHANNEL = 'connect'

    if (-not $dependenciesReady) {
        $npm = Join-Path (Split-Path -Parent $node) 'npm.cmd'
        & $npm ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Correct the network or registry problem and rerun setup.' }
        Set-Content -LiteralPath $dependencyStamp -Value $lockHash -Encoding ascii
    }
    Write-Host 'Node.js, Bambu Studio, Bambu Connect protocol, and workbench dependencies are ready.'
    if ($PrepareOnly) { exit 0 }

    if (-not (Get-Process -Name 'Bambu Connect' -ErrorAction SilentlyContinue)) {
        Start-Process -FilePath $connect
    }
    $port = & $node '--env-file-if-exists=.env' '-p' 'process.env.DDY_PORT || process.env.PORT || 4173'
    if ($LASTEXITCODE -ne 0 -or $port -notmatch '^\d+$' -or [int]$port -lt 1 -or [int]$port -gt 65535) { throw 'Invalid workbench port. Check DDY_PORT in .env.' }
    $health = $null
    try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 2 } catch {}
    if ($health.mode -eq 'live' -and $health.channel -eq 'connect') {
        Start-Process "http://127.0.0.1:$port/"
        Write-Host "The workbench is already running at http://127.0.0.1:$port/."
        exit 0
    }
    & $node '--env-file-if-exists=.env' 'app/server.mjs' '--live' '--open'
    exit $LASTEXITCODE
} catch {
    Write-Error $_ -ErrorAction Continue
    exit 1
} finally {
    Pop-Location
}
