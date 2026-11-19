# Opens the test copy of Yapanese (this folder's code) in place of the
# installed one. Only one can run at a time, so the installed copy is closed.
$dir = Split-Path -Parent $PSScriptRoot
Get-Process Yapanese -ErrorAction SilentlyContinue | Stop-Process -Force
Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" |
  Where-Object { $_.ExecutablePath -like "$dir*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 800
Start-Process -FilePath "$dir\node_modules\electron\dist\electron.exe" -ArgumentList '.' -WorkingDirectory $dir
