@echo off
taskkill /F /IM TokenPet.exe >nul 2>&1
taskkill /F /IM QuotaWidget.exe >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*token-pet*server.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"
