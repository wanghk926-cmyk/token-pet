@echo off
chcp 65001 >nul
node "%~dp0setup-accounts.mjs"
pause
