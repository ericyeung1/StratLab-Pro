# Run React + Vite frontend on http://localhost:5173 (Windows local development)
$ErrorActionPreference = "Stop"

$env:VITE_API_BASE = "http://localhost:8000"
npx vite --host 127.0.0.1 --port 5173
