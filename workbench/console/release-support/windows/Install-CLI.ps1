param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$bin = Join-Path $PSScriptRoot 'bin'
$exe = Join-Path $bin 'arachne.exe'
if (!$Remove -and !(Test-Path $exe -PathType Leaf)) { throw "Missing $exe" }
$path = [Environment]::GetEnvironmentVariable('Path', 'User')
$present = @($path -split ';' | Where-Object { $_.TrimEnd('\') -ieq $bin }).Count -gt 0
if (($Remove -and !$present) -or (!$Remove -and $present)) { return }
$entries = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ine $bin })
if (!$Remove) { $entries += $bin }
$updated = $entries -join ';'
if ($updated -cne $path) { [Environment]::SetEnvironmentVariable('Path', $updated, 'User') }
Write-Output 'Arachne CLI user PATH updated. Open a new terminal to use it.'
