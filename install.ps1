# SPDX-License-Identifier: MIT
#
# Pymtheg standalone installer for Windows: downloads a bundle with its own
# Node.js runtime from GitHub Releases, so neither Node nor npm is needed.
#
#   irm https://raw.githubusercontent.com/KarlLivesey/pymtheg/main/install.ps1 | iex
#
# Upgrade:   pymtheg upgrade (or run the same command again).
# Uninstall: & ([scriptblock]::Create((irm https://raw.githubusercontent.com/KarlLivesey/pymtheg/main/install.ps1))) -Uninstall
#
# Environment: PYMTHEG_VERSION, PYMTHEG_INSTALL_DIR (default %LOCALAPPDATA%\pymtheg),
# PYMTHEG_BIN_DIR (default %LOCALAPPDATA%\pymtheg\bin, added to your user PATH),
# PYMTHEG_DOWNLOAD_BASE (files are read from BASE/TAG/, "latest" from BASE/latest).
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = 'KarlLivesey/pymtheg'
$InstallDir = if ($env:PYMTHEG_INSTALL_DIR) { $env:PYMTHEG_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'pymtheg' }
$BinDir = if ($env:PYMTHEG_BIN_DIR) { $env:PYMTHEG_BIN_DIR } else { Join-Path $InstallDir 'bin' }
$Base = if ($env:PYMTHEG_DOWNLOAD_BASE) { $env:PYMTHEG_DOWNLOAD_BASE.TrimEnd('/') } else { "https://github.com/$Repo/releases/download" }
$Versions = Join-Path $InstallDir 'versions'
$Current = Join-Path $InstallDir 'current'
$Shim = Join-Path $BinDir 'pymtheg.cmd'

function Test-Ours {
  (Test-Path $Versions) -and -not (Get-ChildItem -Force $InstallDir | Where-Object { $_.Name -notin 'versions', 'current', 'bin' })
}

if ($Uninstall) {
  # Agents started from the entries 'pymtheg install' added would fail once
  # the program is gone, so those go first. Global entries only.
  $Installed = Join-Path $Current 'bin\pymtheg.cmd'
  if (Test-Path $Installed) {
    & $Installed uninstall --yes --location global
    if ($LASTEXITCODE -ne 0) { Write-Host "Could not remove Pymtheg's agent entries; see above. Continuing." }
  }
  if (Test-Path $Shim) { Remove-Item -Force $Shim }
  if (Test-Path $InstallDir) {
    if (-not (Test-Ours)) { throw "$InstallDir does not look like a Pymtheg install; nothing removed." }
    if (Test-Path $Current) { (Get-Item $Current).Delete() }
    Remove-Item -Recurse -Force $InstallDir
  }
  Write-Host "Pymtheg uninstalled (removed $InstallDir)."
  Write-Host "Kept: your trust answers and caches, each project's .pymtheg\ folder, and entries added to one project with 'pymtheg install --location local'."
  return
}

$arch = $env:PROCESSOR_ARCHITECTURE
if ($arch -ne 'AMD64') { throw "Pymtheg's Windows bundle is for x64; this machine is $arch." }
$target = 'win-x64'

$version = $env:PYMTHEG_VERSION
if (-not $version) {
  try {
    if ($env:PYMTHEG_DOWNLOAD_BASE) {
      $version = (Invoke-RestMethod "$Base/latest").Trim()
    } else {
      $version = (Invoke-RestMethod "https://api.github.com/repos/$Repo/releases/latest").tag_name
    }
  } catch { $version = $null }
}
if (-not $version) { throw 'Could not find the latest release; set PYMTHEG_VERSION (for example v0.2.0).' }
if (-not $version.StartsWith('v')) { $version = "v$version" }

$asset = "pymtheg-$target.zip"
Write-Host "Installing Pymtheg $version ($target)..."
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("pymtheg-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
try {
  Invoke-WebRequest "$Base/$version/$asset" -OutFile (Join-Path $tmp $asset)
  Invoke-WebRequest "$Base/$version/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS')
  $line = Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { ($_ -split '\s+')[1] -eq $asset } | Select-Object -First 1
  if (-not $line) { throw "SHA256SUMS of $version has no entry for $asset." }
  $want = ($line -split '\s+')[0].ToLower()
  $got = (Get-FileHash -Algorithm SHA256 (Join-Path $tmp $asset)).Hash.ToLower()
  if ($got -ne $want) { throw "$asset does not match SHA256SUMS ($got, expected $want); nothing installed." }

  New-Item -ItemType Directory -Force $Versions | Out-Null
  if (-not (Test-Ours)) { throw "$InstallDir holds other files; set PYMTHEG_INSTALL_DIR to an empty or new folder." }
  $dest = Join-Path $Versions $version
  $unpack = Join-Path $tmp 'unpack'
  Expand-Archive (Join-Path $tmp $asset) -DestinationPath $unpack
  if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
  Move-Item (Join-Path $unpack "pymtheg-$target") $dest
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}

if (Test-Path $Current) { (Get-Item $Current).Delete() }
New-Item -ItemType Junction -Path $Current -Target $dest | Out-Null
New-Item -ItemType Directory -Force $BinDir | Out-Null
Set-Content -Encoding ASCII $Shim "@`"$Current\bin\pymtheg.cmd`" %*"
Write-Host "Installed $dest"
Write-Host "Linked    $Shim"

# Older versions; one still in use is left for the next run.
Get-ChildItem $Versions -Directory | Where-Object { $_.FullName -ne $dest } | ForEach-Object {
  try { Remove-Item -Recurse -Force $_.FullName; Write-Host "Removed   $($_.Name)" } catch { }
}

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $BinDir)) {
  [Environment]::SetEnvironmentVariable('Path', (@($BinDir) + ($userPath -split ';' | Where-Object { $_ })) -join ';', 'User')
  Write-Host "Added $BinDir to your user PATH; open a new terminal to use it."
}
$first = Get-Command pymtheg -ErrorAction SilentlyContinue | Select-Object -First 1
if ($first -and $first.Source -ne $Shim -and (($env:Path -split ';') -contains $BinDir)) {
  Write-Host ''
  Write-Host 'Warning: another pymtheg comes earlier on your PATH and runs instead:'
  Write-Host "  $($first.Source)"
  Write-Host "Remove the other copy (for an npm install: npm rm -g pymtheg) or put $BinDir first on PATH."
}
Write-Host ''
Write-Host 'Done. Next: pymtheg install (adds Pymtheg to your coding agents), then in a project: pymtheg init'
