@echo off
setlocal
cd /d "%~dp0"
set "OLD_KATHA=E:\coding\topic katha"
set "TOPICS=%OLD_KATHA%\topics"
set "SHASTRA=%OLD_KATHA%\shastra"
echo.
echo =====================================================
echo  Katha V2 - import local Katha to TEST Firebase only
echo =====================================================
echo.
echo Source: %OLD_KATHA%
echo Target: Firebase project katha-v2
echo Original files will only be READ; no local copies are deleted.
echo Cloud-only documents will NOT be deleted.
echo.
if not exist "%TOPICS%\" if not exist "%SHASTRA%\" (
  echo ERROR: Neither source folder exists: topics / shastra.
  echo No upload attempted.
  pause
  exit /b 1
)
where py >nul 2>&1
if not errorlevel 1 (
  set "PYTHON=py -3"
) else (
  where python >nul 2>&1
  if errorlevel 1 (
    echo ERROR: Python not found. No upload attempted.
    pause
    exit /b 1
  )
  set "PYTHON=python"
)
echo Checking source files...
%PYTHON% "scripts\upload_to_firebase.py" --topics-dir "%TOPICS%" --shastra-dir "%SHASTRA%" --dry-run
if errorlevel 1 (
  echo Source check failed. No upload attempted.
  pause
  exit /b 1
)
echo.
choice /C YN /M "Upload these Katha files to the NEW katha-v2 Firestore now"
if errorlevel 2 (
  echo Upload cancelled.
  pause
  exit /b 0
)
echo.
echo Sign in with the Firebase Authentication Email/Password user
echo belonging to the katha-v2 project and authorized as admin.
echo Do NOT share the password in chat.
echo.
%PYTHON% "scripts\upload_to_firebase.py" --topics-dir "%TOPICS%" --shastra-dir "%SHASTRA%"
set "CODE=%ERRORLEVEL%"
echo.
if not "%CODE%"=="0" echo Upload returned error code %CODE%; see messages above.
if "%CODE%"=="0" echo Import finished. Open https://katha-v2.web.app and sign in.
pause
exit /b %CODE%
