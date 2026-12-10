param(
    [ValidateSet('Check', 'Runtime', 'Build', 'Package')]
    [string]$Action = 'Package',
    [string]$ClientCache = '',
    [string]$SaveClientCache = '',
    [string]$PnpmStore = '',
    [ValidateSet('Auto', 'Required', 'Skip')]
    [string]$InstallerMode = 'Auto'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

function Invoke-BuildStep {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Build step failed with exit code ${LASTEXITCODE}: $Program"
    }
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
        $expectedClientVer = (Get-Content -LiteralPath 'client/package.json' -Raw | ConvertFrom-Json).version
        $cachedMetaPath = Join-Path $ClientCache 'meta.json'
        if ((Test-Path -LiteralPath (Join-Path $ClientCache 'mxu.exe')) -and
            (Test-Path -LiteralPath (Join-Path $ClientCache 'licenses/dependencies/index.json')) -and
            (Test-Path -LiteralPath $cachedMetaPath) -and
            ((Get-Content -LiteralPath $cachedMetaPath -Raw | ConvertFrom-Json).client_version -eq $expectedClientVer)) {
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

    # rustup reads rust-toolchain.toml and pnpm reads client/package.json `packageManager`.
    Invoke-BuildStep 'cargo' @('--version')
    if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
        throw "pnpm is required (declared in client/package.json packageManager). Install pnpm or run 'corepack enable pnpm'."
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
        Invoke-BuildStep 'pnpm' $pnpmInstallArgs
        Invoke-BuildStep 'pnpm' @('build:app')
    } finally {
        Pop-Location
    }
    if ($Action -eq 'Package') {
        $packageArgs = @('run', '--no-project', 'python', 'scripts/release.py', 'package', '--installer', $InstallerMode.ToLowerInvariant())
        if ($SaveClientCache) {
            $packageArgs += @('--save-client-cache', $SaveClientCache)
        }
        Invoke-BuildStep 'uv' $packageArgs
    }
} finally {
    Pop-Location
}
