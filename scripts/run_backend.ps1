# Run FastAPI backend on http://localhost:8000 (Windows local development)
$ErrorActionPreference = "Stop"

Push-Location backend
& .\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload
Pop-Location
