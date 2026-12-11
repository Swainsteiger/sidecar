# Puts the two outside programs Sidecar uses into bin\ (they are not in the repo):
#   adb.exe (+ its two DLLs)  copied from your Android SDK platform-tools
#   PresentMon                downloaded from Intel's GitHub release, checked against a known hash
# Run from the project folder:  powershell -ExecutionPolicy Bypass -File scripts\get-tools.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root "bin"
New-Item -ItemType Directory -Force (Join-Path $bin "presentmon") | Out-Null

# adb: use one adb version only (mixing versions crashes the Car Thing's USB link).
$pt = Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools"
if (Test-Path (Join-Path $pt "adb.exe")) {
  foreach ($f in "adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll") { Copy-Item (Join-Path $pt $f) $bin -Force }
  Write-Host "adb copied from $pt"
} else {
  Write-Host "Android platform-tools not found. Get them from https://developer.android.com/tools/releases/platform-tools,"
  Write-Host "then copy adb.exe, AdbWinApi.dll and AdbWinUsbApi.dll into $bin"
}

# PresentMon 2.6.1 (game FPS). Intel-signed; MIT licensed.
$pm = Join-Path $bin "presentmon\PresentMon-2.6.1-x64.exe"
$sha = "809C339627136CB618B1C702A330045614D90BED42A9A4C74F0D817D8142845A"
if (-not (Test-Path $pm)) {
  $url = "https://github.com/GameTechDev/PresentMon/releases/download/v2.6.1/PresentMon-2.6.1-x64.exe"
  Write-Host "Downloading PresentMon from $url"
  Invoke-WebRequest $url -OutFile $pm -UseBasicParsing
}
$hash = (Get-FileHash $pm -Algorithm SHA256).Hash
if ($hash -ne $sha) { Remove-Item $pm; throw "PresentMon hash mismatch ($hash): file removed" }
$sig = Get-AuthenticodeSignature $pm
if ($sig.Status -ne "Valid") { Remove-Item $pm; throw "PresentMon signature is not valid: file removed" }
Write-Host "PresentMon ready (signed by $($sig.SignerCertificate.Subject.Split(',')[0]))"
