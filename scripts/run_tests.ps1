# Run backend pytest suite and TypeScript quant engine unit tests
$ErrorActionPreference = "Stop"

Write-Host "==> Running TypeScript Quant Engine Unit Tests" -ForegroundColor Cyan
npx --yes tsx --test src/quant/engine.test.ts

Write-Host "==> Running Python Backend Pytest Suite" -ForegroundColor Cyan
Push-Location backend
& .\.venv\Scripts\pytest.exe -v
Pop-Location
