@echo off
rem Startar Loopas koepsoekning lokalt: API-servern och webbservern, i varsitt fonster.
rem Stang fonstren for att stoppa. HTTPS=0 ger http://localhost:5190 utan certifikatvarning.
cd /d "%~dp0"
start "Loopa API (stang for att stoppa)" cmd /k "set PORT=8799&& npm run server:dev"
start "Loopa webb (stang for att stoppa)" cmd /k "set HTTPS=0&& npm run web:dev"
timeout /t 10 /nobreak >nul
start "" http://localhost:5190/hitta
