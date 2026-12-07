# ApexSwing Lab — Windows Dependency Installer (PowerShell 7 / Windows PowerShell 5.1)
$ErrorActionPreference = "Stop"

Write-Host "==> Setting up Python virtual environment in backend\.venv" -ForegroundColor Cyan
python -m venv backend\.venv
& backend\.venv\Scripts\python.exe -m pip install --upgrade pip
& backend\.venv\Scripts\pip.exe install -r backend\requirements.txt

Write-Host "==> Installing frontend & Node dependencies" -ForegroundColor Cyan
npm install

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "==> Created .env from .env.example. Add your API keys locally before starting." -ForegroundColor Yellow
}

Write-Host "==> Installation complete." -ForegroundColor Green
