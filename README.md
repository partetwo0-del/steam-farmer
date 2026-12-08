# SteamFarmer v4.0 Cloud (Web Service para Render)

Panel web PWA en Node.js + Express para farmear horas y cromos en **múltiples cuentas de Steam simultáneamente** desde Render (o cualquier servidor Node.js 18+), instalable en Android/iOS como app.

## Funcionalidades v4.0

- **Interfaz PWA + UI moderna:** Avatares de Steam, miniaturas de juegos activos, barras de progreso por meta, fijar cuentas (`📌`), alias y título personalizado, toasts y modales sin alertas nativas.
- **Seguridad reforzada:**
  - `PANEL_PASSWORD` con bloqueo tras 5 intentos fallidos, cookies firmadas rotables (**Cerrar sesiones en todos los dispositivos**), confirmación de contraseña al exportar respaldo, cabeceras `CSP` + `X-Robots-Tag: noindex`, y registro de auditoría de accesos.
  - Cifrado opcional **AES-256-GCM** para `STEAM_STATE_B64` configurando `STATE_MASTER_KEY`.
- **Automatización Pro:**
  - **Modo Adaptativo** con espera configurable (3 min por defecto) tras jugar un juego real.
  - **Horarios programados** por zona horaria + **Modo Invisible nocturno** (`23:00–07:00`).
  - **Reconexión automática** con backoff exponencial (`30s → 60s → 120s → 300s`).
  - **Priorizar Cromos** (`< 2h` jugadas) y transferencia segura **Desde PC / Token (`SF_ACC:...`)** sin bloqueos de Steam Guard por ubicación.
- **Notificaciones & Auto-Respaldo en la Nube:**
  - Alertas por **Discord Webhook** y/o **Bot de Telegram**.
  - Sincronización automática hacia **GitHub Secret Gist** o **Render API**.

## Variables de entorno en Render

- `PANEL_PASSWORD`: Contraseña de acceso al panel.
- `AUTO_START`: `true`.
- `STEAM_STATE_B64`: Respaldo exportado desde **Ajustes** o desde `SteamFarmer.exe`.
- `STATE_MASTER_KEY`: *(opcional)* Clave maestra para cifrar `STEAM_STATE_B64` con AES-256-GCM.
- `DISCORD_WEBHOOK_URL` / `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`: *(opcional)* Alertas.
- `GITHUB_GIST_TOKEN` + `GITHUB_GIST_ID` o `RENDER_API_KEY` + `RENDER_SERVICE_ID`: *(opcional)* Auto-respaldo automático.

## Pruebas

```powershell
node --test tests/test_v4.mjs
```
