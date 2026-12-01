@echo off
setlocal
"%~dp0resources\workspace\workbench\console\arachne-paint-tools.exe" mcp-release %*
exit /b %errorlevel%
