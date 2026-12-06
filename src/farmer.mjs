import crypto from "node:crypto";
import EventEmitter from "node:events";
import QRCode from "qrcode";
import SteamUser from "steam-user";
import { EAuthSessionGuardType, EAuthTokenPlatformType, LoginSession } from "steam-session";

const MAX_GAMES = 32;
const MAX_LOGS = 200;

function mapPersonaState(name) {
    switch (String(name || "online").toLowerCase()) {
        case "invisible":
            return SteamUser.EPersonaState.Invisible;
        case "away":
            return SteamUser.EPersonaState.Away;
        default:
            return SteamUser.EPersonaState.Online;
    }
}

function mapGuardType(type) {
    switch (type) {
        case EAuthSessionGuardType.DeviceCode:
            return "device_code";
        case EAuthSessionGuardType.EmailCode:
            return "email_code";
        case EAuthSessionGuardType.DeviceConfirmation:
            return "device_confirmation";
        case EAuthSessionGuardType.EmailConfirmation:
            return "email_confirmation";
        default:
            return "unknown";
    }
}

async function fetchPublicXmlGames(steamid) {
    try {
        const url = `https://steamcommunity.com/profiles/${encodeURIComponent(steamid)}/games/?tab=all&xml=1`;
        const resp = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0 SteamFarmerWeb/1.0" },
            signal: AbortSignal.timeout(8000),
        });
        if (!resp.ok) return [];
        const xml = await resp.text();
        const games = [];
        const blocks = xml.matchAll(/<game>([\s\S]*?)<\/game>/gi);
        for (const match of blocks) {
            const block = match[1];
            const idMatch = block.match(/<appID>(\d+)<\/appID>/i);
            const nameMatch = block.match(/<name>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/i);
            const hrsMatch = block.match(/<hoursOnRecord>([\d.,]+)<\/hoursOnRecord>/i);
            if (!idMatch) continue;
            const appid = Number(idMatch[1]);
            if (!appid || appid === 228980) continue;
            const hours = hrsMatch ? Number(hrsMatch[1].replace(/,/g, "")) || 0 : 0;
            games.push({
                appid,
                name: nameMatch ? nameMatch[1].trim() : `Juego ${appid}`,
                playtimeMinutes: Math.round(hours * 60),
                source: "Steam Público",
            });
        }
        return games.sort((a, b) => b.playtimeMinutes - a.playtimeMinutes || a.name.localeCompare(b.name));
    } catch {
        return [];
    }
}

export class CloudFarmerManager extends EventEmitter {
    constructor(store) {
        super();
        this.store = store;
        this.bootTime = Date.now();
        this.clients = new Map();
        this.runtime = new Map();
        this.authSessions = new Map();
        this.logs = [];
        this._unsavedSeconds = 0;

        for (const sid of Object.keys(this.store.accounts)) {
            this.runtime.set(sid, this._defaultRuntime(sid));
        }

        this._tickTimer = setInterval(() => this._tick(), 1000);
    }

    _defaultRuntime(steamid) {
        return {
            steamid,
            status: "disconnected",
            errorMessage: "",
            activeAppIds: [],
            sessionSeconds: 0,
            playingRealApp: 0,
            blocked: false,
        };
    }

    _getRuntime(steamid) {
        const sid = String(steamid);
        if (!this.runtime.has(sid)) {
            this.runtime.set(sid, this._defaultRuntime(sid));
        }
        return this.runtime.get(sid);
    }

    addLog(level, message) {
        const entry = {
            timestamp: new Date().toISOString().slice(11, 19),
            level,
            message,
        };
        this.logs.push(entry);
        if (this.logs.length > MAX_LOGS) {
            this.logs = this.logs.slice(-MAX_LOGS);
        }
        this.emit("log", entry);
    }

    _emitState() {
        this.emit("state", this.getPublicSnapshot());
    }

    _tick() {
        let anyFarming = false;
        for (const [sid, rt] of this.runtime.entries()) {
            if (rt.status === "farming") {
                anyFarming = true;
                rt.sessionSeconds += 1;
                const acc = this.store.accounts[sid];
                if (acc) {
                    acc.totalFarmedSeconds += 1;
                    this._unsavedSeconds += 1;
                }
            }
        }
        if (this._unsavedSeconds >= 60) {
            this.store.save();
            this._unsavedSeconds = 0;
        }
        if (anyFarming) {
            this._emitState();
        }
    }

    _wireAuthSession(reqId, session) {
        this.authSessions.set(reqId, session);

        session.on("remoteInteraction", () => {
            this.emit("auth", { event: "auth_scanned", reqId });
        });

        session.on("authenticated", async () => {
            this.authSessions.delete(reqId);
            const steamid = session.steamID ? session.steamID.getSteamID64() : "";
            const accountName = session.accountName || "";
            const refreshToken = session.refreshToken || "";
            if (steamid && refreshToken) {
                this.store.upsertAccount(steamid, {
                    accountName,
                    personaName: accountName || steamid,
                    refreshToken,
                });
                this.addLog("OK", `Cuenta vinculada: ${accountName || steamid}`);
                this._emitState();
                await this.detectGames(steamid);
            }
            this.emit("auth", {
                event: "auth_success",
                reqId,
                steamid,
                accountName,
            });
        });

        session.on("timeout", () => {
            this.authSessions.delete(reqId);
            this.emit("auth", {
                event: "auth_error",
                reqId,
                error: "Tiempo de espera agotado. Genera un nuevo código.",
            });
        });

        session.on("error", (err) => {
            this.authSessions.delete(reqId);
            this.emit("auth", {
                event: "auth_error",
                reqId,
                error: err?.message || String(err),
            });
        });
    }

    async startQrLogin() {
        const reqId = crypto.randomUUID();
        const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
        this._wireAuthSession(reqId, session);
        const startResult = await session.startWithQR();
        const qrDataUrl = await QRCode.toDataURL(startResult.qrChallengeUrl, {
            width: 240,
            margin: 2,
            color: { dark: "#0e141b", light: "#ffffff" },
        });
        return { reqId, qrDataUrl, url: startResult.qrChallengeUrl };
    }

    async startCredLogin(accountName, password) {
        const reqId = crypto.randomUUID();
        const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
        this._wireAuthSession(reqId, session);
        const result = await session.startWithCredentials({
            accountName: String(accountName || "").trim(),
            password: String(password || ""),
        });
        if (result.actionRequired) {
            const actions = (result.validActions || []).map((a) => ({
                type: mapGuardType(a.type),
                detail: a.detail || "",
            }));
            return {
                reqId,
                actionRequired: true,
                actions,
                detail: actions.map((a) => a.detail).filter(Boolean).join(", "),
            };
        }
        return { reqId, actionRequired: false, actions: [], detail: "" };
    }

    async submitGuardCode(reqId, code) {
        const session = this.authSessions.get(reqId);
        if (!session) {
            throw new Error("Sesión de autenticación expirada.");
        }
        await session.submitSteamGuardCode(String(code || "").trim());
    }

    cancelAuth(reqId) {
        const session = this.authSessions.get(reqId);
        if (session) {
            this.authSessions.delete(reqId);
            try {
                session.cancelLoginAttempt();
            } catch {}
        }
    }

    startAccount(steamid) {
        const sid = String(steamid);
        const acc = this.store.accounts[sid];
        if (!acc) return { ok: false, error: "Cuenta no encontrada." };
        if (!acc.refreshToken) return { ok: false, error: "Cuenta sin token vinculado." };
        if (!acc.games.length) return { ok: false, error: "Selecciona al menos un juego." };

        this.stopAccount(sid, false);

        const rt = this._getRuntime(sid);
        rt.status = "connecting";
        rt.errorMessage = "";
        rt.sessionSeconds = 0;
        rt.blocked = false;
        this._emitState();

        const client = new SteamUser({
            autoRelogin: true,
            renewRefreshTokens: true,
        });
        this.clients.set(sid, client);

        client.on("refreshToken", (newToken) => {
            if (this.clients.get(sid) !== client) return;
            this.store.upsertAccount(sid, { refreshToken: newToken });
        });

        client.on("loggedOn", async () => {
            if (this.clients.get(sid) !== client) return;
            const currentAcc = this.store.accounts[sid];
            if (!currentAcc) return;
            client.setPersona(mapPersonaState(currentAcc.personaState));
            const desired = currentAcc.games.slice(0, MAX_GAMES);
            const active = rt.blocked && currentAcc.autoPause ? [] : desired;
            client.gamesPlayed(active);
            rt.status = rt.blocked && currentAcc.autoPause ? "paused_real_game" : "farming";
            rt.activeAppIds = active;
            rt.errorMessage = "";
            this.addLog("OK", `${currentAcc.personaName || sid}: Farmeando ${active.length} juegos.`);
            this._emitState();
            await this._fetchOwnedAppsWithClient(sid, client);
        });

        client.on("accountInfo", (name) => {
            if (this.clients.get(sid) !== client || !name) return;
            this.store.upsertAccount(sid, { personaName: String(name) });
            this._emitState();
        });

        client.on("playingState", (blocked, playingApp) => {
            if (this.clients.get(sid) !== client) return;
            const currentAcc = this.store.accounts[sid];
            if (!currentAcc) return;
            rt.blocked = Boolean(blocked);
            rt.playingRealApp = Number(playingApp || 0);
            if (currentAcc.autoPause) {
                if (rt.blocked) {
                    client.gamesPlayed([]);
                    rt.status = "paused_real_game";
                    rt.activeAppIds = [];
                    this.addLog("WARN", `${currentAcc.personaName || sid}: Auto-pausado (jugando AppID ${rt.playingRealApp}).`);
                } else {
                    const desired = currentAcc.games.slice(0, MAX_GAMES);
                    client.gamesPlayed(desired);
                    rt.status = "farming";
                    rt.activeAppIds = desired;
                    this.addLog("INFO", `${currentAcc.personaName || sid}: Reanudado automáticamente.`);
                }
                this._emitState();
            }
        });

        client.on("error", (err) => {
            if (this.clients.get(sid) !== client) return;
            rt.status = "error";
            rt.errorMessage = err?.message || String(err);
            rt.activeAppIds = [];
            this.addLog("ERROR", `${sid}: ${rt.errorMessage}`);
            this._emitState();
        });

        client.on("disconnected", (eresult, msg) => {
            if (this.clients.get(sid) !== client) return;
            rt.status = "disconnected";
            rt.activeAppIds = [];
            this.addLog("INFO", `${sid}: Desconectado (${msg || eresult}).`);
            this._emitState();
        });

        try {
            client.logOn({ refreshToken: acc.refreshToken });
            return { ok: true };
        } catch (err) {
            this.clients.delete(sid);
            rt.status = "error";
            rt.errorMessage = err?.message || String(err);
            this._emitState();
            return { ok: false, error: rt.errorMessage };
        }
    }

    stopAccount(steamid, logDisconnect = true) {
        const sid = String(steamid);
        const client = this.clients.get(sid);
        this.clients.delete(sid);
        if (client) {
            try {
                client.gamesPlayed([]);
            } catch {}
            try {
                client.logOff();
            } catch {}
        }
        const rt = this._getRuntime(sid);
        rt.status = "disconnected";
        rt.activeAppIds = [];
        rt.playingRealApp = 0;
        if (logDisconnect) {
            this.addLog("INFO", `${sid}: Detenido.`);
            this.store.save();
            this._emitState();
        }
    }

    startAll() {
        let started = 0;
        const errors = [];
        for (const [sid, acc] of Object.entries(this.store.accounts)) {
            if (!acc.enabled || !acc.refreshToken) continue;
            if (!acc.games.length) {
                errors.push(`${acc.personaName || sid}: sin juegos seleccionados`);
                continue;
            }
            const res = this.startAccount(sid);
            if (res.ok) started += 1;
            else errors.push(`${acc.personaName || sid}: ${res.error}`);
        }
        return { started, errors };
    }

    stopAll() {
        for (const sid of Array.from(this.clients.keys())) {
            this.stopAccount(sid);
        }
        this.store.save();
        this._emitState();
    }

    updateGames(steamid, appids) {
        const sid = String(steamid);
        const clean = [...new Set((appids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_GAMES);
        const acc = this.store.upsertAccount(sid, { games: clean });
        const client = this.clients.get(sid);
        const rt = this._getRuntime(sid);
        if (client && rt.status === "farming") {
            client.gamesPlayed(clean);
            rt.activeAppIds = clean;
        }
        this._emitState();
        return acc.games;
    }

    updateOptions(steamid, opts) {
        const sid = String(steamid);
        const acc = this.store.accounts[sid];
        if (!acc) return null;
        const patch = {};
        if (["online", "invisible", "away"].includes(opts.personaState)) {
            patch.personaState = opts.personaState;
        }
        if (typeof opts.autoPause === "boolean") {
            patch.autoPause = opts.autoPause;
        }
        if (typeof opts.enabled === "boolean") {
            patch.enabled = opts.enabled;
        }
        const updated = this.store.upsertAccount(sid, patch);
        const client = this.clients.get(sid);
        const rt = this._getRuntime(sid);
        if (client && (rt.status === "farming" || rt.status === "paused_real_game")) {
            if (patch.personaState) {
                try {
                    client.setPersona(mapPersonaState(patch.personaState));
                } catch {}
            }
            if (typeof patch.autoPause === "boolean") {
                const active = rt.blocked && updated.autoPause ? [] : updated.games.slice(0, MAX_GAMES);
                try {
                    client.gamesPlayed(active);
                    rt.activeAppIds = active;
                    rt.status = rt.blocked && updated.autoPause ? "paused_real_game" : "farming";
                } catch {}
            }
        }
        this._emitState();
        return updated;
    }

    async _fetchOwnedAppsWithClient(sid, client) {
        try {
            if (!client.steamID) return [];
            const resp = await client.getUserOwnedApps(client.steamID, {
                includePlayedFreeGames: true,
                includeFreeSub: true,
            });
            const games = (resp?.apps || [])
                .map((app) => ({
                    appid: Number(app.appid),
                    name: String(app.name || `Juego ${app.appid}`),
                    playtimeMinutes: Number(app.playtime_forever || 0),
                    source: "Biblioteca Steam",
                }))
                .sort((a, b) => b.playtimeMinutes - a.playtimeMinutes || a.name.localeCompare(b.name));

            const acc = this.store.accounts[sid];
            const patch = { detectedGames: games };
            if (acc && acc.games.length === 0 && games.length > 0) {
                patch.games = games.slice(0, MAX_GAMES).map((g) => g.appid);
            }
            this.store.upsertAccount(sid, patch);
            this.addLog("INFO", `${acc?.personaName || sid}: ${games.length} juegos detectados en Biblioteca Steam.`);
            this._emitState();
            return games;
        } catch {
            return [];
        }
    }

    async detectGames(steamid) {
        const sid = String(steamid);
        const client = this.clients.get(sid);
        if (client && client.steamID) {
            const liveGames = await this._fetchOwnedAppsWithClient(sid, client);
            if (liveGames.length > 0) return liveGames;
        }

        const xmlGames = await fetchPublicXmlGames(sid);
        if (xmlGames.length > 0) {
            const acc = this.store.accounts[sid];
            const patch = { detectedGames: xmlGames };
            if (acc && acc.games.length === 0) {
                patch.games = xmlGames.slice(0, MAX_GAMES).map((g) => g.appid);
            }
            this.store.upsertAccount(sid, patch);
            this.addLog("INFO", `${acc?.personaName || sid}: ${xmlGames.length} juegos detectados (Perfil Público).`);
            this._emitState();
        }
        return xmlGames;
    }

    removeAccount(steamid) {
        const sid = String(steamid);
        this.stopAccount(sid, false);
        this.runtime.delete(sid);
        const removed = this.store.removeAccount(sid);
        if (removed) {
            this.addLog("INFO", `${sid}: Cuenta eliminada.`);
            this._emitState();
        }
        return removed;
    }

    getPublicSnapshot() {
        const accounts = Object.values(this.store.accounts).map((acc) => {
            const rt = this._getRuntime(acc.steamid);
            return {
                steamid: acc.steamid,
                accountName: acc.accountName,
                personaName: acc.personaName,
                hasToken: Boolean(acc.refreshToken),
                personaState: acc.personaState,
                autoPause: acc.autoPause,
                enabled: acc.enabled,
                games: acc.games,
                detectedGames: acc.detectedGames,
                totalFarmedSeconds: acc.totalFarmedSeconds,
                status: rt.status,
                errorMessage: rt.errorMessage,
                activeAppIds: rt.activeAppIds,
                sessionSeconds: rt.sessionSeconds,
                playingRealApp: rt.playingRealApp,
            };
        });

        let farmingAccounts = 0;
        let activeGames = 0;
        for (const acc of accounts) {
            if (acc.status === "farming") {
                farmingAccounts += 1;
                activeGames += acc.activeAppIds.length;
            }
        }

        return {
            accounts,
            summary: {
                farmingAccounts,
                activeGames,
                totalAccounts: accounts.length,
                memoryMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
                uptimeSeconds: Math.floor((Date.now() - this.bootTime) / 1000),
            },
            logs: this.logs,
        };
    }

    shutdown() {
        clearInterval(this._tickTimer);
        this.stopAll();
        for (const reqId of Array.from(this.authSessions.keys())) {
            this.cancelAuth(reqId);
        }
        this.store.save();
    }
}
