@echo off
rem Lexisora HRMS server: allow office PCs to reach HTTPS (443) and call media (7881 TCP, 7882 UDP).
rem Right-click -> "Run as administrator", once, on the HRMS server PC only.
netsh advfirewall firewall add rule name="HRMS HTTPS (443)" dir=in action=allow protocol=TCP localport=443 profile=any
netsh advfirewall firewall add rule name="HRMS calls media TCP (7881)" dir=in action=allow protocol=TCP localport=7881 profile=any
netsh advfirewall firewall add rule name="HRMS calls media UDP (7882)" dir=in action=allow protocol=UDP localport=7882 profile=any
echo.
echo Done.
pause
