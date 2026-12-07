# Initialize local SQLite database and Parquet data directory
$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path "data\parquet", "data\backups" | Out-Null

Write-Host "==> Applying Alembic migrations (SQLite)" -ForegroundColor Cyan
Push-Location backend
& .\.venv\Scripts\alembic.exe upgrade head
Pop-Location

Write-Host "==> Database initialized in .\data\swing_lab.db" -ForegroundColor Green
