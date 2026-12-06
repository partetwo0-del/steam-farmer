import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { CloudFarmerManager } from "./src/farmer.mjs";
import { StateStore } from "./src/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PANEL_PASSWORD = (process.env.PANEL_PASSWORD || "").trim();
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const COOKIE_NAME = "sf_session";

const store = new StateStore(path.join(__dirname, "data"));
const farmer = new CloudFarmerManager(store);

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));

const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

app.use((_req, res, next) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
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
    const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("hex");
    return `${payload}.${sig}`;
}

function verifySessionToken(token) {
    if (!token || !token.includes(".")) return false;
    const [payload, sig] = token.split(".", 2);
    const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("hex");
    try {
        return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch {
        return false;
    }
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

function safeEqualStrings(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

function isHttpsRequest(req) {
    return req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

app.post("/api/auth/login", (req, res) => {
    if (!PANEL_PASSWORD) {
        return res.json({ ok: true });
    }
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const record = loginAttempts.get(ip);
    if (record && now - record.firstAt < LOGIN_WINDOW_MS && record.count >= MAX_LOGIN_ATTEMPTS) {
        return res.status(429).json({ error: "Demasiados intentos fallidos. Espera unos minutos." });
    }

    const candidate = String(req.body?.password || "");
    if (!safeEqualStrings(candidate, PANEL_PASSWORD)) {
        const nextRecord = !record || now - record.firstAt >= LOGIN_WINDOW_MS
            ? { count: 1, firstAt: now }
            : { count: record.count + 1, firstAt: record.firstAt };
        loginAttempts.set(ip, nextRecord);
        return res.status(401).json({ error: "Contraseña incorrecta." });
    }

    loginAttempts.delete(ip);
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

app.get("/api/state", requireAuth, (_req, res) => {
    res.json(farmer.getPublicSnapshot());
});

app.get("/api/events", requireAuth, (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent("state", farmer.getPublicSnapshot());

    const onState = (snap) => sendEvent("state", snap);
    const onLog = (entry) => sendEvent("log", entry);
    const onAuth = (ev) => sendEvent("auth", ev);

    farmer.on("state", onState);
    farmer.on("log", onLog);
    farmer.on("auth", onAuth);

    const keepAlive = setInterval(() => {
        res.write(": ping\n\n");
    }, 25000);

    req.on("close", () => {
        clearInterval(keepAlive);
        farmer.off("state", onState);
        farmer.off("log", onLog);
        farmer.off("auth", onAuth);
    });
});

app.post("/api/steam/qr", requireAuth, async (_req, res) => {
    try {
        const result = await farmer.startQrLogin();
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err?.message || String(err) });
    }
});

app.post("/api/steam/cred", requireAuth, async (req, res) => {
    try {
        const result = await farmer.startCredLogin(req.body?.accountName, req.body?.password);
        res.json(result);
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

app.post("/api/accounts/start-all", requireAuth, (_req, res) => {
    res.json(farmer.startAll());
});

app.post("/api/accounts/stop-all", requireAuth, (_req, res) => {
    farmer.stopAll();
    res.json({ ok: true });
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
    res.json({
        env_name: "STEAM_STATE_B64",
        value: store.exportBase64(),
    });
});

app.use(express.static(path.join(__dirname, "public")));

app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

const server = app.listen(PORT, "0.0.0.0", () => {
    farmer.addLog("INFO", `SteamFarmer Web escuchando en puerto ${PORT}.`);
    if (process.env.AUTO_START !== "false" && Object.keys(store.accounts).length > 0) {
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
