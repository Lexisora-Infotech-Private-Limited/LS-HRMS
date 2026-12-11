@echo off
rem Lexisora HRMS: trust the office HRMS server's HTTPS certificate on this PC (once per PC).
rem Keep this file next to hrms-root.crt and double-click it. No admin rights needed.
rem Chrome and Edge pick it up after a browser restart.
setlocal
set CERT=%~dp0hrms-root.crt
if not exist "%CERT%" (
  echo hrms-root.crt was not found next to this file.
  pause
  exit /b 1
)
certutil -user -addstore -f Root "%CERT%"
if errorlevel 1 (
  echo Could not install the certificate.
  pause
  exit /b 1
)
echo.
echo Done. Close and reopen Chrome / Edge, then open the HRMS with https://
pause
