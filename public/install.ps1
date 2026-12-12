# Keep preference changes local even when pasted into an existing PowerShell session.
param([string]$SetupCode = '')
& {
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Use the macOS or Linux command at __BITBAY_ORIGIN__/cli' }
$Version = if ($env:BITBAY_VERSION) { $env:BITBAY_VERSION } else { '__BITBAY_VERSION__' }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid BITBAY_VERSION' }
$Processor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$Arch = switch ($Processor) {
  'AMD64' { 'amd64' }
  'ARM64' { 'arm64' }
  default { throw 'Bitbay requires an x86-64 or ARM64 processor.' }
}
$Destination = if ($env:BITBAY_INSTALL_DIR) { $env:BITBAY_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Bitbay\bin' }
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  $Archive = "bitbay_${Version}_windows_${Arch}.zip"
  $Base = "__BITBAY_DOWNLOAD_ORIGIN__/cli/v${Version}"
  Write-Host "Downloading Bitbay $Version for Windows/$Arch..."
  Invoke-WebRequest -UseBasicParsing "$Base/$Archive" -OutFile (Join-Path $Temp $Archive)
  Invoke-WebRequest -UseBasicParsing "$Base/checksums.txt" -OutFile (Join-Path $Temp 'checksums.txt')
  $Expected = foreach ($Line in Get-Content (Join-Path $Temp 'checksums.txt')) {
    if ($Line -match "^([a-f0-9]{64})\s+$([Regex]::Escape($Archive))$") { $Matches[1] }
  }
  $Actual = (Get-FileHash (Join-Path $Temp $Archive) -Algorithm SHA256).Hash
  if (@($Expected).Count -ne 1 -or $Actual -ne $Expected) { throw 'Checksum verification failed' }
  Expand-Archive (Join-Path $Temp $Archive) -DestinationPath $Temp
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  Copy-Item (Join-Path $Temp 'bitbay.exe') (Join-Path $Destination 'bitbay.exe') -Force
  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($UserPath -split ';') -notcontains $Destination) { [Environment]::SetEnvironmentVariable('Path', "$UserPath;$Destination", 'User') }
  if (($env:Path -split ';') -notcontains $Destination) { $env:Path = "$Destination;$env:Path" }
  Write-Host "Bitbay $Version installed in $Destination"
} finally { Remove-Item -LiteralPath $Temp -Recurse -Force }
if ($env:BITBAY_INSTALL_ONLY -eq '1') { return }
$Cli = Join-Path $Destination 'bitbay.exe'
if ($SetupCode) {
  $SetupCode | & $Cli provider start --login --url "__BITBAY_ORIGIN__" --token-stdin
} else {
  & $Cli provider start --login --url "__BITBAY_ORIGIN__"
}
if ($LASTEXITCODE -ne 0) { throw "Bitbay provider exited with code $LASTEXITCODE." }
}
