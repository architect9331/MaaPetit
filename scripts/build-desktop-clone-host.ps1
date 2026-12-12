param(
    [switch]$CopyToRoot
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$helperProject = Join-Path $projectRoot 'client/desktop-clone-host/DesktopCloneHost.csproj'
$publishDir = Join-Path $projectRoot '.build/desktop-clone-host-publish'
$publishedExe = Join-Path $publishDir 'DesktopCloneHost.exe'

if (-not (Test-Path -LiteralPath $helperProject)) {
    throw "Desktop clone helper project not found: $helperProject"
}

New-Item -ItemType Directory -Path $publishDir -Force | Out-Null
& dotnet publish $helperProject `
    -c Release `
    -r win-x64 `
    --self-contained true `
    -p:PublishSingleFile=true `
    -o $publishDir
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $publishedExe)) {
    throw "Desktop clone helper publish failed with exit code $LASTEXITCODE."
}

$debugTarget = Join-Path $projectRoot 'client/src-tauri/target/debug'
if (Test-Path -LiteralPath $debugTarget) {
    Copy-Item -LiteralPath $publishedExe `
        -Destination (Join-Path $debugTarget 'DesktopCloneHost.exe') `
        -Force
}

if ($CopyToRoot) {
    Copy-Item -LiteralPath $publishedExe `
        -Destination (Join-Path $projectRoot 'DesktopCloneHost.exe') `
        -Force
}

Write-Host "Desktop clone helper ready: $publishedExe"
