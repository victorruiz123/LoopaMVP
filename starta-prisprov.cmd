@echo off
rem Startar Loopas prisprov lokalt: bara prisprovet, utan resten av servern och utan webben.
rem Varje korning pa sidan kostar EN SerpApi-sokning (ca 0,2 kr). Kraver SERPAPI_API_KEY i server\.env.
rem Stang fonstret for att stoppa. Sidan: http://localhost:8800/pristest
cd /d "%~dp0"
start "Loopa prisprov (stang for att stoppa)" cmd /k "npm run prisprov"
timeout /t 6 /nobreak >nul
start "" http://localhost:8800/pristest
