$ErrorActionPreference = 'Stop'
$Version = if ($env:BITBAY_VERSION) { $env:BITBAY_VERSION } else { '0.1.0' }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid BITBAY_VERSION' }
$Arch = switch ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()) { 'X64' { 'amd64' } 'Arm64' { 'arm64' } default { throw 'Unsupported architecture' } }
$Destination = if ($env:BITBAY_INSTALL_DIR) { $env:BITBAY_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Bitbay\bin' }
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  $Archive = "bitbay_${Version}_windows_${Arch}.zip"
  $Base = "https://github.com/s1liconcow/Bitbay/releases/download/cli%2Fv${Version}"
  Invoke-WebRequest "$Base/$Archive" -OutFile (Join-Path $Temp $Archive)
  $Checksums = (Invoke-WebRequest "$Base/checksums.txt").Content
  $Expected = ($Checksums -split "`n" | Where-Object { $_ -match "\s+$([Regex]::Escape($Archive))\s*$" }) -split '\s+' | Select-Object -First 1
  $Actual = (Get-FileHash (Join-Path $Temp $Archive) -Algorithm SHA256).Hash
  if (!$Expected -or $Actual -ne $Expected) { throw 'Checksum verification failed' }
  Expand-Archive (Join-Path $Temp $Archive) -DestinationPath $Temp
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  Copy-Item (Join-Path $Temp 'bitbay.exe') (Join-Path $Destination 'bitbay.exe') -Force
  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (($UserPath -split ';') -notcontains $Destination) { [Environment]::SetEnvironmentVariable('Path', "$UserPath;$Destination", 'User') }
  $env:Path = "$Destination;$env:Path"
  Write-Host "Bitbay $Version installed. Run: bitbay auth login"
} finally { Remove-Item $Temp -Recurse -Force }
