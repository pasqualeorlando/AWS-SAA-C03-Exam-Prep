@echo off
rem Local preview on http://localhost:8000 (only reachable from this machine).
rem The site still signs in to and reads from Supabase, so site\config.js must be filled in.
cd /d "%~dp0site"
start "" http://localhost:8000/
python -m http.server 8000 --bind 127.0.0.1
