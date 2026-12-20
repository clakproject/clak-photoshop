# Builds the plug-in package (.ccx) into dist\ and installs it for the current user, with Adobe's
# Unified Plugin Installer Agent. Photoshop picks up the new version when it starts: quit it first.
param(
    # Stop after building the package.
    [switch]$NoInstall
)
$ErrorActionPreference = 'Stop'

$source = Join-Path $PSScriptRoot 'src'
$manifest = Get-Content (Join-Path $source 'manifest.json') -Raw | ConvertFrom-Json
$dist = Join-Path $PSScriptRoot 'dist'
$package = Join-Path $dist "photoshop-clak-$($manifest.version).ccx"

# Every script must at least parse: UXP shows no error when one does not.
if (Get-Command node -ErrorAction SilentlyContinue) {
    Get-ChildItem $source -Filter *.js | ForEach-Object {
        node --check $_.FullName
        if ($LASTEXITCODE -ne 0) { throw "$($_.Name) does not parse" }
    }
}

New-Item -ItemType Directory -Force $dist | Out-Null
if (Test-Path $package) { Remove-Item $package }
# A .ccx is a zip with manifest.json at its root.
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($source, $package)
Write-Host "Package: $package"
if ($NoInstall) { return }

$upia = Join-Path ${env:CommonProgramFiles} 'Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe'
if (-not (Test-Path $upia)) {
    throw "Adobe's plug-in installer was not found: install the Creative Cloud app, or open $package."
}
# The installer refuses a version that is already there: the old one goes first.
& $upia --remove $manifest.name | Out-Null
& $upia --install $package
if ($LASTEXITCODE -ne 0) { throw "The installation failed." }
Write-Host 'Installed. A Photoshop that is already open picks it up when restarted.'
