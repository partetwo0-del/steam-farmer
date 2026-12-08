import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { CloudSync } from "./src/cloud_sync.mjs";
import { CloudFarmerManager, POPULAR_GAMES, fetchAppTitle, searchSteamStore } from "./src/farmer.mjs";
import { Notifier } from "./src/notifier.mjs";
import { StateStore } from "./src/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PANEL_PASSWORD = (process.env.PANEL_PASSWORD || "").trim();
let sessionSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const COOKIE_NAME = "sf_session";

const store = new StateStore(path.join(__dirname, "data"));
let farmer;
const notifier = new Notifier(store, (lvl, msg) => farmer?.addLog(lvl, msg));
const cloudSync = new CloudSync(store, (lvl, msg) => farmer?.addLog(lvl, msg));
farmer = new CloudFarmerManager(store, notifier, cloudSync);
store.onChange = () => cloudSync.scheduleSync();

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "2mb" }));

const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const securityAudit = [];

function recordAudit(req, action, ok) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    securityAudit.unshift({
        timestamp: new Date().toISOString().replace("T", " ").slice(0, 19),
        ip,
        action,
        ok: Boolean(ok),
    });
    if (securityAudit.length > 50) securityAudit.length = 50;
}

const CSP_HEADER = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://shared.fastly.steamstatic.com https://cdn.cloudflare.steamstatic.com https://avatars.steamstatic.com https://avatars.akamai.steamstatic.com",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
].join("; ");

app.use((_req, res, next) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", CSP_HEADER);
    next();
});

app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
});

function parseCookies(req) {
    const header = req.headers.cookie || "";
    const out = {};
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) out[k] = decodeURIComponent(v);
    }
    return out;
}

function signSessionToken() {
    const payload = `auth:${Date.now()}`;
    const sig = crypto.createHmac("sha256", sessionSecret).update(payload).digest("hex");
    return `${payload}.${sig}`;
}

function verifySessionToken(token) {
    if (!token || !token.includes(".")) return false;
    const [payload, sig] = token.split(".", 2);
    const expected = crypto.createHmac("sha256", sessionSecret).update(payload).digest("hex");
    try {
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch {
        return false;
    }
}

function safeEqualStrings(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

function isHttpsRequest(req) {
    return req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

function isAuthorized(req) {
    if (!PANEL_PASSWORD) return true;
    const cookies = parseCookies(req);
    return verifySessionToken(cookies[COOKIE_NAME]);
}

function requireAuth(req, res, next) {
    if (isAuthorized(req)) return next();
    res.status(401).json({ error: "No autorizado. Inicia sesión en el panel." });
}

app.get("/health", (_req, res) => {
    const snap = farmer.getPublicSnapshot();
    res.status(200).json({
        status: "ok",
        uptime_seconds: snap.summary.uptimeSeconds,
        farming_accounts: snap.summary.farmingAccounts,
        active_games: snap.summary.activeGames,
        memory_mb: snap.summary.memoryMb,
    });
});

app.get("/api/auth/status", (req, res) => {
    res.json({
        passwordRequired: Boolean(PANEL_PASSWORD),
        authenticated: isAuthorized(req),
    });
});

app.post("/api/auth/login", (req, res) => {
    if (!PANEL_PASSWORD) return res.json({ ok: true });
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (record && now - record.firstAt < LOGIN_WINDOW_MS && record.count >= MAX_LOGIN_ATTEMPTS) {
        recordAudit(req, "login_rate_limited", false);
        return res.status(429).json({ error: "Demasiados intentos fallidos. Espera unos minutos." });
    }
    const candidate = String(req.body?.password || "");
    if (!safeEqualStrings(candidate, PANEL_PASSWORD)) {
        const nextRecord = !record || now - record.firstAt >= LOGIN_WINDOW_MS
            ? { count: 1, firstAt: now }
            : { count: record.count + 1, firstAt: record.firstAt };
        loginAttempts.set(ip, nextRecord);
        recordAudit(req, "login_failed", false);
        return res.status(401).json({ error: "Contraseña incorrecta." });
    }
    loginAttempts.delete(ip);
    recordAudit(req, "login_ok", true);
    const token = signSessionToken();
    const secureAttr = isHttpsRequest(req) ? "; Secure" : "";
    res.setHeader(
        "Set-Cookie",
        `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureAttr}`
    );
    return res.json({ ok: true });
});

app.post("/api/auth/logout", (req, res) => {
    const secureAttr = isHttpsRequest(req) ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`);
    res.json({ ok: true });
});

app.post("/api/auth/revoke-all", requireAuth, (req, res) => {
    sessionSecret = crypto.randomBytes(32).toString("hex");
    recordAudit(req, "revoke_all_sessions", true);
    const secureAttr = isHttpsRequest(req) ? "; Secure" : "";
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureAttr}`);
    res.json({ ok: true });
});

app.get("/api/security/audit", requireAuth, (_req, res) => {
    res.json({ events: securityAudit });
});

app.get("/api/state", requireAuth, (_req, res) => {
    res.json(farmer.getPublicSnapshot());
});

app.get("/api/events", requireAuth, (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    sendEvent("state", farmer.getPublicSnapshot());

    const onState = (snap) => sendEvent("state", snap);
    const onLog = (entry) => sendEvent("log", entry);
    const onAuth = (ev) => sendEvent("auth", ev);

    farmer.on("state", onState);
    farmer.on("log", onLog);
    farmer.on("auth", onAuth);

    const keepAlive = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
        clearInterval(keepAlive);
        farmer.off("state", onState);
        farmer.off("log", onLog);
        farmer.off("auth", onAuth);
    });
});

app.get("/api/store/search", requireAuth, async (req, res) => {
    res.json({ results: await searchSteamStore(req.query.q || "", 15) });
});

app.get("/api/catalog/popular", requireAuth, (_req, res) => {
    res.json({
        items: Object.entries(POPULAR_GAMES).map(([appid, name]) => ({ appid: Number(appid), name })),
    });
});

app.post("/api/profiles/active", requireAuth, (req, res) => {
    if (!store.setActiveProfile(req.body?.name)) return res.status(404).json({ error: "Perfil no encontrado." });
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json({ ok: true });
});

app.post("/api/profiles/create", requireAuth, (req, res) => {
    const r = store.createProfile(req.body?.name);
    if (!r.ok) return res.status(400).json(r);
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json(r);
});

app.post("/api/profiles/duplicate", requireAuth, (req, res) => {
    const r = store.duplicateProfile(req.body?.sourceName, req.body?.newName);
    if (!r.ok) return res.status(400).json(r);
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json(r);
});

app.post("/api/profiles/rename", requireAuth, (req, res) => {
    const r = store.renameProfile(req.body?.oldName, req.body?.newName);
    if (!r.ok) return res.status(400).json(r);
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json(r);
});

app.delete("/api/profiles/:name", requireAuth, (req, res) => {
    const r = store.deleteProfile(req.params.name);
    if (!r.ok) return res.status(400).json(r);
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json(r);
});

app.post("/api/profiles/games/add", requireAuth, async (req, res) => {
    const aid = Number(req.body?.appid);
    let name = String(req.body?.name || "").trim();
    if (!name && aid > 0) name = await fetchAppTitle(aid);
    const r = store.addProfileGame(aid, name);
    if (!r.ok) return res.status(400).json(r);
    farmer.emit("state", farmer.getPublicSnapshot());
    return res.json(r);
});

app.post("/api/profiles/games/toggle", requireAuth, (req, res) => {
    store.toggleProfileGame(req.body?.appid, req.body?.enabled);
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true });
});

app.post("/api/profiles/games/toggle-all", requireAuth, (req, res) => {
    store.setAllProfileGamesEnabled(req.body?.enabled);
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true });
});

app.post("/api/profiles/games/target", requireAuth, (req, res) => {
    store.setProfileGameTarget(req.body?.appid, req.body?.targetHours);
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true });
});

app.post("/api/profiles/games/clear", requireAuth, (_req, res) => {
    store.clearProfileGames();
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true });
});

app.delete("/api/profiles/games/:appid", requireAuth, (req, res) => {
    store.removeProfileGame(req.params.appid);
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true });
});

app.post("/api/settings", requireAuth, (req, res) => {
    store.updateSettings(req.body || {});
    farmer.emit("state", farmer.getPublicSnapshot());
    res.json({ ok: true, settings: farmer.getPublicSnapshot().settings });
});

app.post("/api/logs/clear", requireAuth, (_req, res) => {
    farmer.clearLogs();
    res.json({ ok: true });
});

app.post("/api/notifications/test", requireAuth, async (_req, res) => {
    const r = await notifier.sendTest();
    if (!r.ok) return res.status(400).json(r);
    return res.json(r);
});

app.post("/api/cloud/sync", requireAuth, async (_req, res) => {
    const r = await cloudSync.pushBackup();
    farmer.emit("state", farmer.getPublicSnapshot());
    if (!r.ok) return res.status(400).json(r);
    return res.json(r);
});

app.post("/api/steam/qr", requireAuth, async (_req, res) => {
    try {
        res.json(await farmer.startQrLogin());
    } catch (err) {
        res.status(500).json({ error: err?.message || String(err) });
    }
});

app.post("/api/steam/cred", requireAuth, async (req, res) => {
    try {
        res.json(await farmer.startCredLogin(req.body?.accountName, req.body?.password));
    } catch (err) {
        res.status(400).json({ error: err?.message || String(err) });
    }
});

app.post("/api/steam/guard", requireAuth, async (req, res) => {
    try {
        await farmer.submitGuardCode(req.body?.reqId, req.body?.code);
        res.json({ ok: true });
    } catch (err) {
        res.status(400).json({ error: err?.message || String(err) });
    }
});

app.post("/api/steam/cancel", requireAuth, (req, res) => {
    farmer.cancelAuth(req.body?.reqId);
    res.json({ ok: true });
});

app.post("/api/steam/token", requireAuth, async (req, res) => {
    const result = await farmer.importAccountFromTokenOrBundle(req.body?.input, Boolean(req.body?.autoStart));
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
});

app.post("/api/accounts/start-all", requireAuth, (_req, res) => {
    res.json(farmer.startAll());
});

app.post("/api/accounts/stop-all", requireAuth, (_req, res) => {
    farmer.stopAll();
    res.json({ ok: true });
});

app.post("/api/accounts/refresh-all-games", requireAuth, async (_req, res) => {
    res.json(await farmer.refreshAllAccountsGames());
});

app.post("/api/accounts/prioritize-cards", requireAuth, (_req, res) => {
    res.json(farmer.prioritizeCardDropsForAll());
});

app.post("/api/accounts/:steamid/start", requireAuth, (req, res) => {
    const result = farmer.startAccount(req.params.steamid);
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
});

app.post("/api/accounts/:steamid/stop", requireAuth, (req, res) => {
    farmer.stopAccount(req.params.steamid);
    res.json({ ok: true });
});

app.post("/api/accounts/:steamid/games", requireAuth, (req, res) => {
    const games = farmer.updateGames(req.params.steamid, req.body?.appids);
    res.json({ ok: true, games });
});

app.post("/api/accounts/:steamid/apply-profile", requireAuth, (req, res) => {
    const result = farmer.applyProfileToAccount(req.params.steamid, req.body?.profileName);
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
});

app.post("/api/accounts/:steamid/detect-games", requireAuth, async (req, res) => {
    const games = await farmer.detectGames(req.params.steamid);
    res.json({ ok: true, games });
});

app.post("/api/accounts/:steamid/options", requireAuth, (req, res) => {
    const updated = farmer.updateOptions(req.params.steamid, req.body || {});
    if (!updated) return res.status(404).json({ error: "Cuenta no encontrada." });
    return res.json({ ok: true });
});

app.delete("/api/accounts/:steamid", requireAuth, (req, res) => {
    const removed = farmer.removeAccount(req.params.steamid);
    if (!removed) return res.status(404).json({ error: "Cuenta no encontrada." });
    return res.json({ ok: true });
});

app.get("/api/export/render-env", requireAuth, (_req, res) => {
    if (PANEL_PASSWORD) {
        return res.status(403).json({ error: "Confirmación de contraseña requerida vía POST." });
    }
    return res.json({ env_name: "STEAM_STATE_B64", value: store.exportBase64() });
});

app.post("/api/export/render-env", requireAuth, (req, res) => {
    if (PANEL_PASSWORD && !safeEqualStrings(String(req.body?.password || ""), PANEL_PASSWORD)) {
        recordAudit(req, "export_denied", false);
        return res.status(403).json({ error: "Contraseña incorrecta para exportar." });
    }
    recordAudit(req, "export_state", true);
    return res.json({ env_name: "STEAM_STATE_B64", value: store.exportBase64() });
});

app.post("/api/import/render-env", requireAuth, (req, res) => {
    try {
        const merge = Boolean(req.body?.merge);
        if (!merge) farmer.stopAll();
        store.importBase64(req.body?.value, merge);
        recordAudit(req, "import_state", true);
        farmer.addLog("OK", `Estado importado (${Object.keys(store.accounts).length} cuentas).`);
        farmer.emit("state", farmer.getPublicSnapshot());
        res.json({ ok: true, accounts: Object.keys(store.accounts).length });
    } catch (err) {
        res.status(400).json({ error: err?.message || String(err) });
    }
});

app.use(express.static(path.join(__dirname, "public")));

app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

const server = app.listen(PORT, "0.0.0.0", async () => {
    farmer.addLog("INFO", `SteamFarmer v4.0 Cloud escuchando en puerto ${PORT}.`);
    await cloudSync.pullBackupIfNeeded();
    if (process.env.AUTO_START !== "false" && store.settings.autoStart && Object.keys(store.accounts).length > 0) {
        const res = farmer.startAll();
        farmer.addLog("INFO", `Auto-inicio: ${res.started} cuentas conectando.`);
    }
});

function gracefulShutdown() {
    farmer.shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2500);
}

process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);
