param(
    [ValidateSet('Check', 'Runtime', 'Build', 'Local', 'Package')]
    [string]$Action = 'Package',
    [string]$ClientCache = '',
    [string]$SaveClientCache = '',
    [string]$PnpmStore = '',
    [ValidateSet('Auto', 'Required', 'Skip')]
    [string]$InstallerMode = 'Auto'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$originalPath = $env:PATH
$originalCorepackPrompt = $env:COREPACK_ENABLE_DOWNLOAD_PROMPT

function Invoke-BuildStep {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Build step failed with exit code ${LASTEXITCODE}: $Program"
    }
}

function Update-LocalClient {
    $builtClientPath = Join-Path $projectRoot 'client/src-tauri/target/release/mxu.exe'
    $localClientPath = Join-Path $projectRoot 'MaaPetit.exe'
    $expectedVersion = (Get-Content -LiteralPath 'client/package.json' -Raw | ConvertFrom-Json).version
    if ((Get-Item -LiteralPath $builtClientPath).VersionInfo.ProductVersion -ne $expectedVersion) {
        throw 'Built client version does not match client/package.json; local client was not replaced.'
    }
    $runningClient = Get-CimInstance Win32_Process -Filter "Name = 'MaaPetit.exe'" |
        Where-Object { $_.ExecutablePath -eq $localClientPath -or -not $_.ExecutablePath }
    if ($runningClient) {
        throw "Client compiled, but MaaPetit.exe is running. Close it and rerun -Action Local. Built client: $builtClientPath"
    }
    $builtHash = (Get-FileHash -LiteralPath $builtClientPath -Algorithm SHA256).Hash
    if (Test-Path -LiteralPath $localClientPath) {
        if ((Get-FileHash -LiteralPath $localClientPath -Algorithm SHA256).Hash -eq $builtHash) {
            Write-Host "Local client is already current: $localClientPath ($expectedVersion)"
            return
        }
        $backupRoot = Join-Path $projectRoot '.build/client-backups'
        $backupName = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N')
        $backupDir = Join-Path $backupRoot $backupName
        New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
        Copy-Item -LiteralPath $localClientPath -Destination (Join-Path $backupDir 'MaaPetit.exe')
        Write-Host "Previous client backed up: $backupDir"
        Get-ChildItem -LiteralPath $backupRoot -Directory |
            Sort-Object Name -Descending |
            Select-Object -Skip 3 |
            Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
    Copy-Item -LiteralPath $builtClientPath -Destination $localClientPath -Force
    if ((Get-FileHash -LiteralPath $localClientPath -Algorithm SHA256).Hash -ne $builtHash) {
        throw 'Local client SHA-256 does not match the build output.'
    }
    Write-Host "Local client updated and verified: $localClientPath ($expectedVersion)"
}

Push-Location -LiteralPath $projectRoot
try {
    Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'check')
    if ($Action -eq 'Check') { return }
    if ($Action -eq 'Runtime') {
        Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'prepare', '--output', '.build/runtime', '--clean')
        return
    }
    if ($Action -eq 'Package' -and $ClientCache) {
        & uv run --no-project python scripts/release.py check-client-cache --dir $ClientCache
        if ($LASTEXITCODE -eq 0) {
            Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'package', '--client-cache', $ClientCache, '--installer', $InstallerMode.ToLowerInvariant())
            return
        }
        Write-Host "Prebuilt client cache unavailable; building desktop client from source."
    }

    # Verify toolchains declared in .node-version, rust-toolchain.toml, and client/package.json.
    $expectedNode = 'v' + (Get-Content -LiteralPath '.node-version' -Raw).Trim()
    $actualNode = "$(cmd /c 'node --version 2>nul')".Trim()
    if ($LASTEXITCODE -ne 0 -or -not $actualNode) {
        throw "Node.js $expectedNode is required (declared in .node-version)."
    }
    if ($actualNode -ne $expectedNode) {
        if ($Action -eq 'Package') {
            throw "Release builds require Node.js $expectedNode (found $actualNode)."
        }
        Write-Warning "Node.js $actualNode differs from pinned $expectedNode (.node-version); continuing local build."
    }

    # rustup reads rust-toolchain.toml automatically.
    Invoke-BuildStep 'cargo' @('--version')

    # Prefer pnpm already on PATH (e.g. CI pnpm/action-setup); otherwise enable via Corepack.
    $pnpmCommand = if (Get-Command 'pnpm' -ErrorAction SilentlyContinue) {
        'pnpm'
    } else {
        $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
        $pnpmBin = Join-Path $projectRoot '.build/bin'
        New-Item -ItemType Directory -Path $pnpmBin -Force | Out-Null
        Invoke-BuildStep 'corepack' @('enable', 'pnpm', '--install-directory', $pnpmBin)
        # Tauri's beforeBuildCommand also needs pnpm on its inherited PATH.
        $env:PATH = $pnpmBin + ';' + $env:PATH
        Join-Path $pnpmBin 'pnpm.cmd'
    }
    Push-Location -LiteralPath (Join-Path $projectRoot 'client')
    try {
        $pnpmInstallArgs = @('install', '--frozen-lockfile')
        if ($PnpmStore) {
            $resolvedPnpmStore = if ([System.IO.Path]::IsPathRooted($PnpmStore)) {
                $PnpmStore
            } else {
                Join-Path $projectRoot $PnpmStore
            }
            $pnpmInstallArgs += @('--store-dir', $resolvedPnpmStore)
        }
        Invoke-BuildStep $pnpmCommand $pnpmInstallArgs
        Invoke-BuildStep $pnpmCommand @('build:app')
    } finally {
        Pop-Location
    }
    if ($Action -eq 'Local') {
        Update-LocalClient
    }
    if ($Action -eq 'Package') {
        $packageArgs = @('run', '--no-project', 'python', 'scripts/release.py', 'package', '--installer', $InstallerMode.ToLowerInvariant())
        if ($SaveClientCache) {
            $packageArgs += @('--save-client-cache', $SaveClientCache)
        }
        Invoke-BuildStep 'uv' $packageArgs
    }
} finally {
    $env:PATH = $originalPath
    $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = $originalCorepackPrompt
    Pop-Location
}
