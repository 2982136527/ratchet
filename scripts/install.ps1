# Install Ratchet from a GitHub release into the current user's profile (no admin).
#
#   irm https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.ps1 | iex
#
# Parameters (when running the script directly):
#   -Version vX.Y.Z    Release tag to install (default: latest)
#   -InstallDir <path> Install directory (default: %LOCALAPPDATA%\Programs\ratchet\bin)
[CmdletBinding()]
param(
  [string]$Version = $env:RATCHET_VERSION,
  [string]$InstallDir = $env:RATCHET_INSTALL_DIR
)

$ErrorActionPreference = "Stop"
$Repo = "2982136527/ratchet"
$Asset = "ratchet-windows-x64.exe"
$BaseUrl = if ($env:RATCHET_BASE_URL) { $env:RATCHET_BASE_URL } else { "https://github.com/$Repo" }
$OnWindows = [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT

if ($OnWindows) {
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch {
    # PowerShell 7 on newer runtimes ignores this; Windows PowerShell 5.1 needs it.
  }
}

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
  $InstallDir = Join-Path $env:LOCALAPPDATA "Programs\ratchet\bin"
}

if ([string]::IsNullOrWhiteSpace($Version)) {
  $latest = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "ratchet-install" }
  $Version = $latest.tag_name
}

if ($Version -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+') {
  throw "version must look like vX.Y.Z (got: $Version)"
}

$releaseUrl = "$BaseUrl/releases/download/$Version"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("ratchet-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp | Out-Null

try {
  Write-Host "Downloading ratchet $Version for windows-x64..."
  $assetPath = Join-Path $tmp $Asset
  $sumsPath = Join-Path $tmp "SHA256SUMS"
  Invoke-WebRequest -Uri "$releaseUrl/$Asset" -OutFile $assetPath -UseBasicParsing
  Invoke-WebRequest -Uri "$releaseUrl/SHA256SUMS" -OutFile $sumsPath -UseBasicParsing

  $line = Get-Content $sumsPath | Where-Object { $_ -match ("\s+" + [regex]::Escape($Asset) + "$") } | Select-Object -First 1
  if (-not $line) { throw "SHA256SUMS has no entry for $Asset" }

  $expected = ($line -split '\s+')[0].ToLowerInvariant()
  $actual = (Get-FileHash -Path $assetPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) {
    throw "checksum mismatch for ${Asset}: expected $expected, got $actual"
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  $target = Join-Path $InstallDir "ratchet.exe"
  Copy-Item -Path $assetPath -Destination $target -Force
  Write-Host "Installed $target"

  if ($OnWindows) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $entries = @()
    if (-not [string]::IsNullOrWhiteSpace($userPath)) {
      $entries = $userPath -split ';' | Where-Object { $_ }
    }
    if ($entries -notcontains $InstallDir) {
      [Environment]::SetEnvironmentVariable("Path", (($entries + $InstallDir) -join ';'), "User")
      Write-Host "Added $InstallDir to your user PATH. Open a new terminal to use ratchet."
    }
  }

  $installed = & $target --version
  Write-Host "ratchet $installed is ready"
} finally {
  Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
