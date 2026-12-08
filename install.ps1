# SPDX-License-Identifier: MIT
#
# Pymtheg standalone installer for Windows: downloads a bundle with its own
# Node.js runtime from GitHub Releases, so neither Node nor npm is needed.
#
#   irm https://raw.githubusercontent.com/KarlLivesey/pymtheg/main/install.ps1 | iex
#
# Upgrade:   pymtheg upgrade (or run the same command again).
# Uninstall: & ([scriptblock]::Create((irm https://raw.githubusercontent.com/KarlLivesey/pymtheg/main/install.ps1))) -Uninstall
#            (refused while Pymtheg sessions run from it; -Force stops them and removes it)
#
# Environment: PYMTHEG_VERSION, PYMTHEG_INSTALL_DIR (default %LOCALAPPDATA%\pymtheg),
# PYMTHEG_BIN_DIR (default %LOCALAPPDATA%\pymtheg\bin, added to your user PATH),
# PYMTHEG_DOWNLOAD_BASE (files are read from BASE/TAG/, "latest" from BASE/latest).
param([switch]$Uninstall, [switch]$Force)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = 'KarlLivesey/pymtheg'
$InstallDir = if ($env:PYMTHEG_INSTALL_DIR) { $env:PYMTHEG_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'pymtheg' }
if (-not [System.IO.Path]::IsPathRooted($InstallDir)) { throw 'PYMTHEG_INSTALL_DIR must be an absolute path.' }
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
if ($InstallDir -eq [System.IO.Path]::GetPathRoot($InstallDir)) { throw 'PYMTHEG_INSTALL_DIR must not be a drive root.' }
$InstallDir = $InstallDir.TrimEnd('\', '/')
$BinDir = if ($env:PYMTHEG_BIN_DIR) { $env:PYMTHEG_BIN_DIR } else { Join-Path $InstallDir 'bin' }
$Base = if ($env:PYMTHEG_DOWNLOAD_BASE) { $env:PYMTHEG_DOWNLOAD_BASE.TrimEnd('/') } else { "https://github.com/$Repo/releases/download" }
$Versions = Join-Path $InstallDir 'versions'
$Current = Join-Path $InstallDir 'current'
$Shim = Join-Path $BinDir 'pymtheg.cmd'
# The install record: which folder this installer owns and the versions it made there.
$Receipt = Join-Path $InstallDir '.pymtheg-install'

# A release tag is used as a folder name: one plain path part, never . or ..
function Test-Version($v) { ($v -cmatch '^v[0-9][0-9A-Za-z._-]*$') -and ($v -notmatch '\.\.') }
function Test-Link($path) {
  $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  [bool]($item -and ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint))
}

# The one version in a folder made before install records (0.2.0): it holds only
# versions, current and bin, and current is a junction to one of its version folders.
function Get-LegacyVersion {
  if (Get-ChildItem -LiteralPath $InstallDir -Force | Where-Object { $_.Name -notin 'versions', 'current', 'bin', '.lock' }) { return $null }
  if (-not (Test-Path -LiteralPath $Versions -PathType Container) -or (Test-Link $Versions) -or -not (Test-Link $Current)) { return $null }
  try {
    $target = @((Get-Item -LiteralPath $Current -Force).Target)[0] -replace '^\\(\?\?|\\\?)\\', ''
    $target = [System.IO.Path]::GetFullPath($target).TrimEnd('\')
  } catch { return $null }
  $v = Split-Path -Leaf $target
  if ((Test-Version $v) -and $target -eq (Join-Path $Versions $v)) { return $v }
  return $null
}

# Throws unless this installer owns $InstallDir: its record names the folder, or it
# is a 0.2.0 install, or (with -New) the folder is empty. Returns the versions it made.
function Get-Owned([switch]$New) {
  if (Test-Path -LiteralPath $Receipt -PathType Leaf) {
    if (Test-Link $Receipt) { throw "$Receipt is not a plain file; nothing changed." }
    $lines = @(Get-Content -LiteralPath $Receipt)
    if ($lines.Count -lt 2 -or $lines[0] -cne 'pymtheg-install 1' -or $lines[1] -ne "root $InstallDir") {
      throw "$Receipt does not record this folder (was it moved or copied?); nothing changed."
    }
    $recorded = @($lines | Select-Object -Skip 2 | Where-Object { $_.StartsWith('version ') } | ForEach-Object { $_.Substring(8) })
    foreach ($v in $recorded) { if (-not (Test-Version $v)) { throw "$Receipt names an unsafe version '$v'; nothing changed." } }
  } elseif (Test-Path -LiteralPath $Receipt) {
    throw "$Receipt is not a plain file; nothing changed."
  } elseif ($New -and -not (Get-ChildItem -LiteralPath $InstallDir -Force | Where-Object { $_.Name -ne '.lock' })) {
    $recorded = @()
  } else {
    $legacy = Get-LegacyVersion
    if (-not $legacy) { throw "$InstallDir was not made by this installer; nothing changed. For a new install, set PYMTHEG_INSTALL_DIR to an empty or new folder." }
    $recorded = @($legacy)
  }
  if ((Test-Link $Versions) -or ((Test-Path -LiteralPath $Versions) -and -not (Test-Path -LiteralPath $Versions -PathType Container))) {
    throw "$Versions is not a plain folder; nothing changed."
  }
  if ((Test-Path -LiteralPath $Current) -and -not (Test-Link $Current)) { throw "$Current is not a junction; nothing changed." }
  return , $recorded
}

function Write-Receipt($versions) {
  $text = @('pymtheg-install 1', "root $InstallDir") + @($versions | ForEach-Object { "version $_" })
  Set-Content -Encoding ASCII -LiteralPath "$Receipt.new" $text
  Move-Item -Force -LiteralPath "$Receipt.new" $Receipt
}

# True when the .cmd shim is absent or the one this installer writes: a single
# line calling current\bin\pymtheg.cmd in this install folder. Anything else
# there is never replaced or removed.
function Test-OurShim {
  if (-not (Test-Path -LiteralPath $Shim)) { return $true }
  if (-not (Test-Path -LiteralPath $Shim -PathType Leaf) -or (Test-Link $Shim)) { return $false }
  $lines = @(Get-Content -LiteralPath $Shim)
  # It names a version folder (or, written by 0.2.x, the current junction).
  if ($lines.Count -ne 1 -or -not ($lines[0] -match '^@"(.+?)\\(current|versions\\[^\\]+)\\bin\\pymtheg\.cmd" %\*$')) { return $false }
  if ($Matches[2] -ne 'current' -and -not (Test-Version ($Matches[2] -replace '^versions\\', ''))) { return $false }
  try { return [System.IO.Path]::GetFullPath($Matches[1]).TrimEnd('\') -eq $InstallDir } catch { return $false }
}

# Removes a version folder the installer made; a junction put in its place goes, not its target.
function Remove-Version($v) {
  $d = Join-Path $Versions $v
  if (Test-Link $d) { (Get-Item -LiteralPath $d -Force).Delete() }
  elseif (Test-Path -LiteralPath $d -PathType Container) { [System.IO.Directory]::Delete($d, $true) }
}

# Removes a version folder only when no running process uses it: Windows
# refuses to rename a folder holding a running node.exe, so it is renamed
# aside first and deleted only then. Returns whether it was removed.
# One installer at a time per install folder (install or upgrade with its
# agent refresh, and uninstall): an exclusive handle on .lock, which Windows
# releases when the process ends, however it ends.
function Lock-Install {
  $path = Join-Path $InstallDir '.lock'
  $waited = $false
  while ($true) {
    try { return [System.IO.File]::Open($path, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [System.IO.IOException] {
      if (-not $waited) { Write-Host 'Another Pymtheg install is running; waiting for it to finish...'; $waited = $true }
      Start-Sleep -Seconds 1
    }
  }
}

# The running processes whose program lies in version folder $v (Pymtheg's
# node.exe), or in any version folder when $v is empty, each with its
# program's path. A process's Path is read from the live process each time,
# and is null once it has exited: it is read once, so a process that exits
# meanwhile is simply not listed.
function Get-VersionHolders($v) {
  $prefix = if ($v) { (Join-Path $Versions $v) + '\' } else { $Versions + '\' }
  @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
    $path = $_.Path
    if ($path -and $path.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { [pscustomobject]@{ Process = $_; Path = $path } }
  })
}

function Remove-UnusedVersion($v) {
  $d = Join-Path $Versions $v
  if (Test-Link $d) { (Get-Item -LiteralPath $d -Force).Delete(); return $true }
  if (-not (Test-Path -LiteralPath $d -PathType Container)) { return $true }
  # Windows renames a folder whose node.exe runs, then cannot delete it: a
  # running process is looked for first.
  # Counted as an array: one holder alone is not unwrapped to an object
  # without .Count (Windows PowerShell 5.1).
  if (@(Get-VersionHolders $v).Count) { return $false }
  $aside = Join-Path $Versions (".prune-" + [guid]::NewGuid())
  try { [System.IO.Directory]::Move($d, $aside) } catch { return $false }
  [System.IO.Directory]::Delete($aside, $true)
  return $true
}

if ($Uninstall) {
  $recorded = $null
  if (Test-Path -LiteralPath $InstallDir) {
    $lock = Lock-Install
    $recorded = Get-Owned
    # Running sessions would fail at their next file load: refuse, changing
    # nothing, unless -Force.
    $holders = @(Get-VersionHolders '' | ForEach-Object { "process $($_.Process.Id) ($(($_.Path.Substring($Versions.Length + 1) -split '[\\/]')[0]))" })
    if ($holders.Count -and -not $Force) {
      throw ("Running Pymtheg processes use ${InstallDir}:`n  " + ($holders -join "`n  ") + "`nClose these sessions (agents, Studio), then run uninstall again; nothing was removed. -Uninstall -Force stops them and removes it.")
    }
    if ($holders.Count) {
      # Windows cannot delete a running program's files: -Force stops them.
      Write-Host ("Stopping these processes, then removing:`n  " + ($holders -join "`n  "))
      # Each is stopped, then the ones stopped are waited for by their
      # handles until they have exited (one Stop-Process could not stop is
      # not waited for). A process one of them started before it stopped (a
      # sync child) is found by the next look: done when a look finds none,
      # and refused when it finds only processes already stopped.
      $tried = @{}
      while (($running = @(Get-VersionHolders '' | ForEach-Object { $_.Process })).Count) {
        if (-not @($running | Where-Object { -not $tried.ContainsKey($_.Id) }).Count) {
          throw ("Could not stop: " + (($running | ForEach-Object { "process $($_.Id)" }) -join ', ') + '; nothing more was removed.')
        }
        foreach ($held in $running) { $tried[$held.Id] = $true }
        $stopped = @($running | Stop-Process -Force -PassThru -ErrorAction SilentlyContinue)
        $stopped | Wait-Process -ErrorAction SilentlyContinue
      }
    }
    # Agents started from the entries 'pymtheg install' added would fail once
    # the program is gone, so those go first. Global entries only.
    $Installed = Join-Path $Current 'bin\pymtheg.cmd'
    if (Test-Path -LiteralPath $Installed) {
      & $Installed uninstall --yes --location global
      if ($LASTEXITCODE -ne 0) { Write-Host "Could not remove Pymtheg's agent entries; see above. Continuing." }
    }
  }
  if (-not (Test-OurShim)) { Write-Host "Left ${Shim}: it is not this installer's shim for $InstallDir." }
  elseif (Test-Path -LiteralPath $Shim) { Remove-Item -Force -LiteralPath $Shim }
  if ($null -ne $recorded) {
    if (Test-Link $Current) { (Get-Item -LiteralPath $Current -Force).Delete() }
    foreach ($v in $recorded) { Remove-Version $v }
    Remove-Item -Force -LiteralPath "$Receipt.new" -ErrorAction SilentlyContinue
    foreach ($dir in $Versions, (Join-Path $InstallDir 'bin')) {
      if ((Test-Path -LiteralPath $dir -PathType Container) -and -not (Get-ChildItem -LiteralPath $dir -Force)) { Remove-Item -LiteralPath $dir }
    }
    # The record goes last, so a folder left behind can still be uninstalled later.
    if ($lock) { $lock.Dispose(); Remove-Item -Force -LiteralPath (Join-Path $InstallDir '.lock') -ErrorAction SilentlyContinue }
    if (-not (Get-ChildItem -LiteralPath $InstallDir -Force | Where-Object { $_.Name -ne '.pymtheg-install' })) {
      Remove-Item -Force -LiteralPath $Receipt -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $InstallDir
    } else {
      Write-Receipt @()
      Write-Host "Left ${InstallDir}: it holds files this installer did not make."
    }
  }
  Write-Host "Pymtheg uninstalled (removed its files in $InstallDir)."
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
if (-not (Test-Version $version)) { throw "'$version' is not a release tag." }

if (-not (Test-OurShim)) { throw "$Shim exists and is not this installer's shim for $InstallDir; nothing changed. Remove it, or set PYMTHEG_BIN_DIR to another folder." }

$asset = "pymtheg-$target.zip"
Write-Host "Installing Pymtheg $version ($target)..."
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("pymtheg-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
$unpack = $null
try {
  Invoke-WebRequest "$Base/$version/$asset" -OutFile (Join-Path $tmp $asset)
  Invoke-WebRequest "$Base/$version/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS')
  $line = Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { ($_ -split '\s+')[1] -eq $asset } | Select-Object -First 1
  if (-not $line) { throw "SHA256SUMS of $version has no entry for $asset." }
  $want = ($line -split '\s+')[0].ToLower()
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead((Join-Path $tmp $asset))
  try { $got = -join ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) } finally { $stream.Dispose() }
  if ($got -ne $want) { throw "$asset does not match SHA256SUMS ($got, expected $want); nothing installed." }

  # Claim the folder and record the new version before it exists.
  New-Item -ItemType Directory -Force $InstallDir | Out-Null
  $lock = Lock-Install
  $recorded = Get-Owned -New
  $dest = Join-Path $Versions $version
  if ((Test-Path -LiteralPath $dest) -and $version -cnotin $recorded) { throw "$dest was not made by this installer; nothing changed." }
  if ($version -cnotin $recorded) { $recorded += $version }
  Write-Receipt $recorded
  New-Item -ItemType Directory -Force $Versions | Out-Null
  $installed = Join-Path $dest '.installed'
  if ((Test-Path -LiteralPath $installed -PathType Leaf) -and (Get-Content -LiteralPath $installed -TotalCount 1) -eq $want) {
    # This release, already installed in full: used as it is, never replaced.
    Write-Host "Reusing   ${dest}: this release is already installed."
  } else {
    # Unpacked beside the versions (the same drive), so the move into place
    # is a rename: the temp folder may be on another drive.
    $unpack = Join-Path $Versions (".unpack-" + [guid]::NewGuid())
    # .NET directly: Expand-Archive comes from a module PowerShell 7's
    # module path can replace with an incompatible one.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $tmp $asset), $unpack)
    # Marks the copy complete, with the archive it came from.
    Set-Content -Encoding ASCII -LiteralPath (Join-Path $unpack "pymtheg-$target\.installed") $want
    # The same version, running: replacing its files would break it.
    if (Remove-UnusedVersion $version) { Move-Item (Join-Path $unpack "pymtheg-$target") $dest }
    else { Write-Host "Kept      ${dest}: it is the same version and in use." }
  }
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  if ($unpack) { Remove-Item -Recurse -Force -LiteralPath $unpack -ErrorAction SilentlyContinue }
}

if (Test-Link $Current) { (Get-Item -LiteralPath $Current -Force).Delete() }
New-Item -ItemType Junction -Path $Current -Target $dest | Out-Null
New-Item -ItemType Directory -Force $BinDir | Out-Null
# The shim names the version folder itself, so a running process is tied to
# its version (not to the current junction, which an upgrade moves).
Set-Content -Encoding ASCII $Shim "@`"$dest\bin\pymtheg.cmd`" %*"
Write-Host "Installed $dest"
Write-Host "Linked    $Shim"

# Older versions this installer made that no running process uses; one still
# in use is removed by a later install. Anything else in versions stays.
# Folders an interrupted prune or install left aside.
Get-ChildItem -LiteralPath $Versions -Directory -Force | Where-Object { $_.Name -like '.prune-*' -or $_.Name -like '.unpack-*' } | ForEach-Object {
  try { [System.IO.Directory]::Delete($_.FullName, $true) } catch { }
}
$kept = @($version)
foreach ($v in $recorded) {
  if ($v -ceq $version -or -not (Test-Path -LiteralPath (Join-Path $Versions $v))) { continue }
  if (Remove-UnusedVersion $v) { Write-Host "Removed   $v" }
  else { $kept += $v; Write-Host "Kept      ${v}: still in use; a later install removes it." }
}
Write-Receipt $kept

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $BinDir)) {
  [Environment]::SetEnvironmentVariable('Path', (@($BinDir) + ($userPath -split ';' | Where-Object { $_ })) -join ';', 'User')
  Write-Host "Added $BinDir to your user PATH; open a new terminal to use it."
}
# `pymtheg upgrade` runs this script with a system PATH and passes the user's
# PATH as PYMTHEG_USER_PATH; it is only used to look for another pymtheg.
if ($env:PYMTHEG_USER_PATH) { $env:Path = $env:PYMTHEG_USER_PATH }
$first = Get-Command pymtheg -ErrorAction SilentlyContinue | Select-Object -First 1
if ($first -and $first.Source -ne $Shim -and (($env:Path -split ';') -contains $BinDir)) {
  Write-Host ''
  Write-Host 'Warning: another pymtheg comes earlier on your PATH and runs instead:'
  Write-Host "  $($first.Source)"
  Write-Host "Remove the other copy (for an npm install: npm rm -g pymtheg) or put $BinDir first on PATH."
}
Write-Host ''
Write-Host 'Done. Next: pymtheg install (adds Pymtheg to your coding agents), then in a project: pymtheg init'

# `pymtheg upgrade` has the agent entries refreshed here, by the new version,
# while this installer still holds the install folder's lock.
if ($env:PYMTHEG_UPGRADE_REFRESH -eq '1') {
  & (Join-Path $Current 'bin\pymtheg.cmd') install --refresh --yes
  $status = $LASTEXITCODE
  $lock.Dispose()
  exit $status
}
$lock.Dispose()
