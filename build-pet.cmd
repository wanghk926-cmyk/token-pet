@echo off
setlocal
set "ROOT=%~dp0"
set "CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
set "WPF=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\WPF"
if not exist "%CSC%" (echo [ERROR] csc.exe not found & exit /b 1)
"%CSC%" /nologo /target:winexe /optimize+ /utf8output /win32icon:"%ROOT%assets\tokenpet.ico" /out:"%ROOT%TokenPet.exe" /r:"%WPF%\PresentationCore.dll" /r:"%WPF%\PresentationFramework.dll" /r:"%WPF%\WindowsBase.dll" /r:System.Xaml.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll "%ROOT%native\TokenPet.cs" "%ROOT%native\SoftMotion.cs"
if errorlevel 1 exit /b 1
echo [OK] Built %ROOT%TokenPet.exe
endlocal
