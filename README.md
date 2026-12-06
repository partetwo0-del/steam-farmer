# SteamFarmer Cloud (Web Service para Render)

Panel web ligero en Node.js + Express para farmear horas y cromos en **múltiples cuentas de Steam simultáneamente** desde Render (o cualquier servidor Node.js 18+).

## Subir a GitHub (`partetwo0-del/steam-farmer`)

Desde esta carpeta (`web_app/`):

```powershell
git push -u origin main
```

*(Asegúrate de haber creado primero el repositorio vacío `steam-farmer` en tu cuenta de GitHub `partetwo0-del`).*

## Despliegue en Render (Web Service Free)

1. Entra a Render → **New +** → **Web Service** y conecta tu repositorio `partetwo0-del/steam-farmer`.
2. Configura:
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. Agrega las **Environment Variables** en Render:
   - `PANEL_PASSWORD`: *(obligatorio recomendado)* contraseña para proteger tu panel web.
   - `AUTO_START`: `true` (conecta tus cuentas automáticamente al iniciar el servidor).
   - `STEAM_STATE_B64`: *(opcional al inicio)* una vez vincules tus cuentas en el panel web, pulsa **"Respaldo Render"** arriba a la derecha y pega ese valor aquí para que tus cuentas y sesiones sobrevivan a reinicios/redeploys de Render Free.
4. En tu **Cron Job** de keep-alive, apunta a:
   `https://TU-APP.onrender.com/health` cada 5–10 minutos.

## Endpoints principales

- `GET /health`: Estado del servidor y métricas básicas (`200 OK`).
- `GET /`: Interfaz web de control multi-cuenta en tiempo real (SSE).
