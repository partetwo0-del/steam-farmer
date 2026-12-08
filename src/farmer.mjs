import crypto from "node:crypto";
import EventEmitter from "node:events";
import QRCode from "qrcode";
import SteamUser from "steam-user";
import { EAuthSessionGuardType, EAuthTokenPlatformType, LoginSession } from "steam-session";

const MAX_GAMES = 32;
const MAX_LOGS = 200;
const BACKOFF_SCHEDULE = [30, 60, 120, 300];
const MAX_RECONNECT_ATTEMPTS = 10;

export const POPULAR_GAMES = {
    730: "Counter-Strike 2",
    440: "Team Fortress 2",
    570: "Dota 2",
    252490: "Rust",
    105600: "Terraria",
    271590: "Grand Theft Auto V",
    1086940: "Baldur's Gate 3",
    1172470: "Apex Legends",
    550: "Left 4 Dead 2",
    322330: "Don't Starve Together",
    251570: "7 Days to Die",
    381210: "Dead by Daylight",
    289070: "Sid Meier's Civilization VI",
    230410: "Warframe",
    1091500: "Cyberpunk 2077",
    431960: "Wallpaper Engine",
    218620: "PAYDAY 2",
    236390: "War Thunder",
    1938090: "Call of Duty",
    1245620: "ELDEN RING",
    322170: "Geometry Dash",
    1966720: "Lethal Company",
    1943950: "Escape the Backrooms",
    489830: "The Elder Scrolls V: Skyrim Special Edition",
    413150: "Stardew Valley",
    367520: "Hollow Knight",
    4000: "Garry's Mod",
    304930: "Unturned",
    438100: "VRChat",
    578080: "PUBG: BATTLEGROUNDS",
    359550: "Tom Clancy's Rainbow Six Siege",
    238960: "Path of Exile",
    1085660: "Destiny 2",
    1623730: "Palworld",
    2379780: "Balatro",
};

export function isHourInWindow(hour, startHour, endHour) {
    const h = ((Number(hour) % 24) + 24) % 24;
    const s = ((Number(startHour) % 24) + 24) % 24;
    const e = ((Number(endHour) % 24) + 24) % 24;
    if (s === e) return true;
    if (s < e) return h >= s && h <= e;
    return h >= s || h <= e;
}

export function getBackoffSeconds(attempt) {
    const idx = Math.max(0, Math.min(BACKOFF_SCHEDULE.length - 1, Number(attempt || 1) - 1));
    return BACKOFF_SCHEDULE[idx];
}

export function buildGamesPlayedList(acc, appids) {
    const cleanIds = (appids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    const title = String(acc?.customTitle || "").trim();
    if (title) {
        return [title, ...cleanIds.slice(0, MAX_GAMES - 1)];
    }
    return cleanIds.slice(0, MAX_GAMES);
}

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

function isFatalTokenError(err) {
    const msg = String(err?.message || "").toLowerCase();
    const code = Number(err?.eresult || 0);
    return (
        code === 5 ||
        code === 63 ||
        code === 87 ||
        msg.includes("invalidpassword") ||
        msg.includes("expired") ||
        msg.includes("revoked")
    );
}

export async function searchSteamStore(query, limit = 12) {
    const cleaned = String(query || "").trim();
    if (!cleaned) return [];
    const results = [];
    const seen = new Set();

    try {
        const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(cleaned)}&l=spanish&cc=US`;
        const resp = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0 SteamFarmerWeb/1.0" },
            signal: AbortSignal.timeout(6000),
        });
        if (resp.ok) {
            const data = await resp.json();
            for (const item of data?.items || []) {
                const aid = Number(item.id);
                if (!aid || seen.has(aid)) continue;
                seen.add(aid);
                const cents = item.price?.final;
                const priceText = cents === 0 ? "Gratis" : cents ? `$${(cents / 100).toFixed(2)}` : "Info";
                results.push({ appid: aid, name: String(item.name || `Juego ${aid}`), priceText });
                if (results.length >= limit) break;
            }
        }
    } catch {}

    if (!results.length) {
        const qLower = cleaned.toLowerCase();
        for (const [aid, pname] of Object.entries(POPULAR_GAMES)) {
            if (pname.toLowerCase().includes(qLower)) {
                results.push({ appid: Number(aid), name: pname, priceText: "Catálogo" });
            }
        }
    }
    return results;
}

export async function fetchAppTitle(appid) {
    const aid = Number(appid);
    if (POPULAR_GAMES[aid]) return POPULAR_GAMES[aid];
    try {
        const url = `https://store.steampowered.com/api/appdetails?appids=${aid}&l=spanish`;
        const resp = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0 SteamFarmerWeb/1.0" },
            signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
            const data = await resp.json();
            const node = data?.[String(aid)];
            if (node?.success && node.data?.name) return String(node.data.name);
        }
    } catch {}
    return `Juego ${aid}`;
}

async function fetchPublicProfileData(steamid) {
    try {
        const url = `https://steamcommunity.com/profiles/${encodeURIComponent(steamid)}/games/?tab=all&xml=1`;
        const resp = await fetch(url, {
            headers: { "User-Agent": "Mozilla/5.0 SteamFarmerWeb/1.0" },
            signal: AbortSignal.timeout(8000),
        });
        if (!resp.ok) return { games: [], avatarUrl: "" };
        const xml = await resp.text();
        const avatarMatch = xml.match(/<avatarMedium>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/avatarMedium>/i)
            || xml.match(/<avatarIcon>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/avatarIcon>/i);
        const avatarUrl = avatarMatch ? avatarMatch[1].trim() : "";

        const games = [];
        for (const match of xml.matchAll(/<game>([\s\S]*?)<\/game>/gi)) {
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
        return {
            avatarUrl,
            games: games.sort((a, b) => b.playtimeMinutes - a.playtimeMinutes || a.name.localeCompare(b.name)),
        };
    } catch {
        return { games: [], avatarUrl: "" };
    }
}

export class CloudFarmerManager extends EventEmitter {
    constructor(store, notifier = null, cloudSync = null) {
        super();
        this.store = store;
        this.notifier = notifier;
        this.cloudSync = cloudSync;
        this.bootTime = Date.now();
        this.clients = new Map();
        this.runtime = new Map();
        this.authSessions = new Map();
        this.logs = [];
        this.sessionStartAt = null;
        this.rotationLastSwitch = Date.now();
        this.rotationCursor = 0;
        this._unsavedSeconds = 0;
        this._lastNightFlag = null;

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
            resumeAt: null,
            reconnectAt: null,
            reconnectAttempts: 0,
            manualStop: false,
            effectivePersona: "",
        };
    }

    _getRuntime(steamid) {
        const sid = String(steamid);
        if (!this.runtime.has(sid)) {
            this.runtime.set(sid, this._defaultRuntime(sid));
        }
        return this.runtime.get(sid);
    }

    _localHourNow() {
        const offsetHours = Number(this.store.settings.scheduleTimezoneOffset ?? -5);
        const shifted = new Date(Date.now() + offsetHours * 3600000);
        return shifted.getUTCHours();
    }

    _desiredPersonaFor(acc) {
        if (this.store.settings.nightInvisibleEnabled) {
            const h = this._localHourNow();
            if (isHourInWindow(h, 23, 6)) {
                return "invisible";
            }
        }
        return acc.personaState || "online";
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

    clearLogs() {
        this.logs = [];
        this._emitState();
    }

    _emitState() {
        this.emit("state", this.getPublicSnapshot());
    }

    _getBatchForAccount(acc) {
        const list = acc.games.slice(0, MAX_GAMES);
        if (this.store.settings.farmingMode !== "rotation" || list.length === 0) {
            return list;
        }
        const batchSize = Math.max(1, Math.min(this.store.settings.rotationBatchSize, list.length));
        const selected = [];
        for (let i = 0; i < batchSize; i++) {
            selected.push(list[(this.rotationCursor + i) % list.length]);
        }
        return selected;
    }

    _applyGamesToClient(sid, client, acc, batch) {
        const payload = buildGamesPlayedList(acc, batch);
        try {
            client.gamesPlayed(payload);
        } catch {}
        return batch;
    }

    _tick() {
        let anyActive = false;
        let anyFarming = false;
        const now = Date.now();
        const localHour = this._localHourNow();
        const scheduleAllowed = !this.store.settings.scheduleEnabled || isHourInWindow(
            localHour,
            this.store.settings.scheduleStartHour,
            this.store.settings.scheduleEndHour
        );

        for (const [sid, rt] of this.runtime.entries()) {
            const acc = this.store.accounts[sid];
            const client = this.clients.get(sid);

            if (rt.status === "farming" && !scheduleAllowed && client) {
                try {
                    client.gamesPlayed([]);
                } catch {}
                rt.status = "scheduled_pause";
                rt.activeAppIds = [];
                anyActive = true;
                this.addLog("INFO", `${acc?.alias || acc?.personaName || sid}: Pausado por horario.`);
                continue;
            }

            if (rt.status === "scheduled_pause" && scheduleAllowed && client && acc) {
                const batch = this._getBatchForAccount(acc);
                rt.activeAppIds = this._applyGamesToClient(sid, client, acc, batch);
                rt.status = "farming";
                anyActive = true;
                this.addLog("OK", `${acc.alias || acc.personaName || sid}: Horario activo. Reanudando.`);
            }

            if (rt.status === "farming") {
                anyActive = true;
                anyFarming = true;
                rt.sessionSeconds += 1;
                if (acc) {
                    acc.totalFarmedSeconds += 1;
                    this._unsavedSeconds += 1;
                    if (client) {
                        const targetPersona = this._desiredPersonaFor(acc);
                        if (rt.effectivePersona !== targetPersona) {
                            rt.effectivePersona = targetPersona;
                            try {
                                client.setPersona(mapPersonaState(targetPersona));
                            } catch {}
                        }
                    }
                }
            } else if (rt.status === "cooldown") {
                anyActive = true;
                if (rt.resumeAt && now >= rt.resumeAt && !rt.blocked) {
                    if (client && acc) {
                        const desired = this._getBatchForAccount(acc);
                        rt.activeAppIds = this._applyGamesToClient(sid, client, acc, desired);
                        rt.status = scheduleAllowed ? "farming" : "scheduled_pause";
                        rt.resumeAt = null;
                        this.addLog("OK", `${acc.alias || acc.personaName || sid}: Cooldown completado. Farmeo reanudado.`);
                        this.notifier?.notify("pause", "Farmeo reanudado", `${acc.alias || acc.personaName || sid} reanudó tras 3 min.`);
                    }
                }
            } else if (rt.status === "reconnecting") {
                anyActive = true;
                if (rt.reconnectAt && now >= rt.reconnectAt && !rt.manualStop) {
                    rt.reconnectAt = null;
                    this.startAccount(sid, true);
                }
            }
        }

        if (anyFarming && this.store.settings.farmingMode === "rotation") {
            const intervalMs = this.store.settings.rotationIntervalMinutes * 60 * 1000;
            if (now - this.rotationLastSwitch >= intervalMs) {
                this.rotationLastSwitch = now;
                this.rotationCursor += Math.max(1, this.store.settings.rotationBatchSize);
                for (const [sid, client] of this.clients.entries()) {
                    const rt = this._getRuntime(sid);
                    const acc = this.store.accounts[sid];
                    if (rt.status === "farming" && acc) {
                        const batch = this._getBatchForAccount(acc);
                        rt.activeAppIds = this._applyGamesToClient(sid, client, acc, batch);
                    }
                }
                this.addLog("INFO", "Rotación automática de lotes aplicada.");
            }
        }

        if (anyFarming && this.store.settings.globalTimerEnabled && this.sessionStartAt) {
            const limitMs = this.store.settings.globalTimerMinutes * 60 * 1000;
            if (now - this.sessionStartAt >= limitMs) {
                this.addLog("INFO", "Temporizador global completado. Deteniendo cuentas...");
                this.notifier?.notify("summary", "Temporizador completado", "Todas las cuentas fueron detenidas al terminar el tiempo límite.");
                this.stopAll();
                return;
            }
        }

        if (!anyActive && this.clients.size === 0 && this.sessionStartAt !== null) {
            this.sessionStartAt = null;
        }

        if (this._unsavedSeconds >= 60) {
            this.store.save(false);
            this._unsavedSeconds = 0;
        }

        if (anyActive) {
            this._emitState();
        }
    }

    _wireAuthSession(reqId, session) {
        this.authSessions.set(reqId, session);
        session.on("remoteInteraction", () => this.emit("auth", { event: "auth_scanned", reqId }));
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
            this.emit("auth", { event: "auth_success", reqId, steamid, accountName });
        });
        session.on("timeout", () => {
            this.authSessions.delete(reqId);
            this.emit("auth", { event: "auth_error", reqId, error: "Tiempo de espera agotado." });
        });
        session.on("error", (err) => {
            this.authSessions.delete(reqId);
            this.emit("auth", { event: "auth_error", reqId, error: err?.message || String(err) });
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
        if (!session) throw new Error("Sesión de autenticación expirada.");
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

    _decodeSteamJwtSub(token) {
        try {
            const parts = String(token || "").trim().split(".");
            if (parts.length !== 3) return "";
            const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
            const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
            const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
            const sub = String(payload?.sub || "").trim();
            return /^\d{17}$/.test(sub) ? sub : "";
        } catch {
            return "";
        }
    }

    async importAccountFromTokenOrBundle(rawInput, autoStart = false) {
        const trimmed = String(rawInput || "").trim();
        if (!trimmed) return { ok: false, error: "Pega un código SF_ACC:... o un refreshToken JWT." };

        if (trimmed.startsWith("SF_ACC:")) {
            let data;
            try {
                data = JSON.parse(Buffer.from(trimmed.slice(7).trim(), "base64").toString("utf8"));
            } catch {
                return { ok: false, error: "Código SF_ACC inválido o incompleto." };
            }
            const sid = String(data?.steamid || "").trim();
            const token = String(data?.refreshToken || "").trim();
            if (!/^\d{17}$/.test(sid) || !token) {
                return { ok: false, error: "El código SF_ACC no contiene SteamID o token válido." };
            }
            const normalized = this.store._normalizeAccounts({ [sid]: data })[sid];
            this.store.upsertAccount(sid, normalized);
            this.addLog("OK", `Cuenta importada desde PC: ${normalized.personaName || sid}`);
            this._emitState();
            if (autoStart && normalized.games.length > 0) this.startAccount(sid);
            return { ok: true, steamid: sid, personaName: normalized.personaName };
        }

        const steamid = this._decodeSteamJwtSub(trimmed);
        if (!steamid) return { ok: false, error: "Token inválido. Debe ser un código SF_ACC:... o un JWT de Steam." };

        this.store.upsertAccount(steamid, {
            refreshToken: trimmed,
            personaName: this.store.accounts[steamid]?.personaName || steamid,
        });
        this.addLog("OK", `Cuenta vinculada por token: ${steamid}`);
        this._emitState();
        await this.detectGames(steamid);

        const acc = this.store.accounts[steamid];
        if (autoStart && acc?.games?.length > 0) this.startAccount(steamid);
        return { ok: true, steamid, personaName: acc?.personaName || steamid };
    }

    _scheduleReconnect(sid, rt, reason) {
        if (rt.manualStop) return;
        if (rt.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
            rt.status = "error";
            rt.errorMessage = reason;
            this.addLog("ERROR", `${sid}: Máximo de reintentos alcanzado (${reason}).`);
            this.notifier?.notify("error", "Cuenta desconectada", `${sid}: ${reason}`);
            this._emitState();
            return;
        }
        rt.reconnectAttempts += 1;
        const delaySec = getBackoffSeconds(rt.reconnectAttempts);
        rt.status = "reconnecting";
        rt.activeAppIds = [];
        rt.reconnectAt = Date.now() + delaySec * 1000;
        rt.errorMessage = reason;
        this.addLog("WARN", `${sid}: ${reason}. Reintento ${rt.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} en ${delaySec}s.`);
        this._emitState();
    }

    startAccount(steamid, isReconnect = false) {
        const sid = String(steamid);
        const acc = this.store.accounts[sid];
        if (!acc) return { ok: false, error: "Cuenta no encontrada." };
        if (!acc.refreshToken) return { ok: false, error: "Cuenta sin token vinculado." };
        if (!acc.games.length) return { ok: false, error: "Selecciona al menos un juego." };

        this.stopAccount(sid, false);

        if (this.sessionStartAt === null) {
            this.sessionStartAt = Date.now();
            this.rotationLastSwitch = Date.now();
            this.store.totalSessions += 1;
            this.store.save(false);
        }

        const rt = this._getRuntime(sid);
        rt.status = "connecting";
        rt.errorMessage = "";
        rt.manualStop = false;
        rt.reconnectAt = null;
        if (!isReconnect) {
            rt.sessionSeconds = 0;
            rt.reconnectAttempts = 0;
        }
        rt.blocked = false;
        this._emitState();

        const client = new SteamUser({ autoRelogin: true, renewRefreshTokens: true });
        this.clients.set(sid, client);

        client.on("refreshToken", (newToken) => {
            if (this.clients.get(sid) !== client) return;
            this.store.upsertAccount(sid, { refreshToken: newToken });
        });

        client.on("loggedOn", async () => {
            if (this.clients.get(sid) !== client) return;
            const currentAcc = this.store.accounts[sid];
            if (!currentAcc) return;
            rt.reconnectAttempts = 0;
            const targetPersona = this._desiredPersonaFor(currentAcc);
            rt.effectivePersona = targetPersona;
            client.setPersona(mapPersonaState(targetPersona));

            const scheduleOk = !this.store.settings.scheduleEnabled || isHourInWindow(
                this._localHourNow(),
                this.store.settings.scheduleStartHour,
                this.store.settings.scheduleEndHour
            );
            const desired = this._getBatchForAccount(currentAcc);
            const useAutoPause = this.store.settings.autoPauseOnRealGame && currentAcc.autoPause;
            if (!scheduleOk) {
                client.gamesPlayed([]);
                rt.status = "scheduled_pause";
                rt.activeAppIds = [];
            } else if (rt.blocked && useAutoPause) {
                client.gamesPlayed([]);
                rt.status = "paused_real_game";
                rt.activeAppIds = [];
            } else {
                rt.activeAppIds = this._applyGamesToClient(sid, client, currentAcc, desired);
                rt.status = "farming";
            }
            rt.errorMessage = "";
            this.addLog("OK", `${currentAcc.alias || currentAcc.personaName || sid}: Conectada (${rt.activeAppIds.length} juegos).`);
            this._emitState();

            try {
                if (client.steamID) {
                    const personas = await client.getPersonas([client.steamID]);
                    const user = personas?.personas?.[sid];
                    if (user?.avatar_url_medium) {
                        this.store.upsertAccount(sid, { avatarUrl: String(user.avatar_url_medium) }, false);
                    }
                }
            } catch {}
            await this._fetchOwnedAppsWithClient(sid, client);
        });

        client.on("accountInfo", (name) => {
            if (this.clients.get(sid) !== client || !name) return;
            this.store.upsertAccount(sid, { personaName: String(name) }, false);
            this._emitState();
        });

        client.on("playingState", (blocked, playingApp) => {
            if (this.clients.get(sid) !== client) return;
            const currentAcc = this.store.accounts[sid];
            if (!currentAcc) return;
            rt.blocked = Boolean(blocked);
            rt.playingRealApp = Number(playingApp || 0);
            if (this.store.settings.autoPauseOnRealGame && currentAcc.autoPause) {
                if (rt.blocked) {
                    client.gamesPlayed([]);
                    rt.status = "paused_real_game";
                    rt.activeAppIds = [];
                    rt.resumeAt = null;
                    this.addLog("WARN", `${currentAcc.alias || currentAcc.personaName || sid}: Auto-pausado (AppID ${rt.playingRealApp}).`);
                    this.notifier?.notify("pause", "Auto-pausa activada", `${currentAcc.alias || currentAcc.personaName || sid} abrió AppID ${rt.playingRealApp}.`);
                } else if (rt.status === "paused_real_game") {
                    const waitMins = Math.max(0, Number(this.store.settings.adaptiveResumeMinutes ?? 3));
                    if (waitMins > 0) {
                        rt.status = "cooldown";
                        rt.activeAppIds = [];
                        rt.resumeAt = Date.now() + waitMins * 60000;
                        this.addLog("INFO", `${currentAcc.alias || currentAcc.personaName || sid}: Juego cerrado. Esperando ${waitMins} min...`);
                    } else {
                        const desired = this._getBatchForAccount(currentAcc);
                        rt.activeAppIds = this._applyGamesToClient(sid, client, currentAcc, desired);
                        rt.status = "farming";
                        rt.resumeAt = null;
                        this.addLog("INFO", `${currentAcc.alias || currentAcc.personaName || sid}: Reanudado.`);
                    }
                }
                this._emitState();
            }
        });

        client.on("error", (err) => {
            if (this.clients.get(sid) !== client) return;
            this.clients.delete(sid);
            const reason = err?.message || String(err);
            if (isFatalTokenError(err)) {
                rt.status = "error";
                rt.errorMessage = `Token expirado o inválido (${reason}). Vuelve a vincular.`;
                rt.activeAppIds = [];
                this.addLog("ERROR", `${sid}: ${rt.errorMessage}`);
                this.notifier?.notify("error", "Token inválido", `${sid}: ${rt.errorMessage}`);
                this._emitState();
            } else {
                this._scheduleReconnect(sid, rt, reason);
            }
        });

        client.on("disconnected", (eresult, msg) => {
            if (this.clients.get(sid) !== client) return;
            this.clients.delete(sid);
            if (rt.manualStop) {
                rt.status = "disconnected";
                rt.activeAppIds = [];
                this._emitState();
            } else {
                this._scheduleReconnect(sid, rt, msg || `Desconectado (${eresult})`);
            }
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
        const rt = this._getRuntime(sid);
        rt.manualStop = true;
        rt.reconnectAt = null;
        rt.resumeAt = null;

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
        rt.status = "disconnected";
        rt.activeAppIds = [];
        rt.playingRealApp = 0;
        if (this.clients.size === 0) {
            this.sessionStartAt = null;
        }
        if (logDisconnect) {
            this.addLog("INFO", `${sid}: Detenido.`);
            this.store.save(false);
            this._emitState();
        }
    }

    startAll() {
        let started = 0;
        const errors = [];
        for (const [sid, acc] of Object.entries(this.store.accounts)) {
            if (!acc.enabled || !acc.refreshToken) continue;
            if (!acc.games.length) {
                errors.push(`${acc.alias || acc.personaName || sid}: sin juegos seleccionados`);
                continue;
            }
            const res = this.startAccount(sid);
            if (res.ok) started += 1;
            else errors.push(`${acc.alias || acc.personaName || sid}: ${res.error}`);
        }
        return { started, errors };
    }

    stopAll() {
        for (const sid of Array.from(this.runtime.keys())) {
            this.stopAccount(sid, false);
        }
        this.sessionStartAt = null;
        this.addLog("INFO", "Todas las cuentas detenidas.");
        this.store.save(false);
        this._emitState();
    }

    updateGames(steamid, appids) {
        const sid = String(steamid);
        const clean = [...new Set((appids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_GAMES);
        const acc = this.store.upsertAccount(sid, { games: clean });
        const client = this.clients.get(sid);
        const rt = this._getRuntime(sid);
        if (client && rt.status === "farming") {
            const batch = this._getBatchForAccount(acc);
            rt.activeAppIds = this._applyGamesToClient(sid, client, acc, batch);
        }
        this._emitState();
        return acc.games;
    }

    applyProfileToAccount(steamid, profileName) {
        const prof = this.store.profiles[profileName || this.store.activeProfile];
        if (!prof) return { ok: false, error: "Perfil no encontrado." };
        const enabledIds = prof.games.filter((g) => g.enabled).map((g) => g.appid).slice(0, MAX_GAMES);
        if (!enabledIds.length) return { ok: false, error: "El perfil no tiene juegos activos." };
        this.updateGames(steamid, enabledIds);
        return { ok: true, count: enabledIds.length };
    }

    prioritizeCardDropsForAll() {
        let updatedAccounts = 0;
        for (const [sid, acc] of Object.entries(this.store.accounts)) {
            const det = acc.detectedGames || [];
            if (!det.length) continue;
            const under2h = det.filter((g) => (g.playtimeMinutes || 0) < 120).map((g) => g.appid);
            const rest = det.filter((g) => (g.playtimeMinutes || 0) >= 120).map((g) => g.appid);
            const nextGames = [...under2h, ...rest].slice(0, MAX_GAMES);
            if (nextGames.length) {
                this.updateGames(sid, nextGames);
                updatedAccounts += 1;
            }
        }
        this.addLog("INFO", `Prioridad de cromos (< 2h) aplicada a ${updatedAccounts} cuentas.`);
        return { ok: true, updatedAccounts };
    }

    updateOptions(steamid, opts) {
        const sid = String(steamid);
        const acc = this.store.accounts[sid];
        if (!acc) return null;
        const patch = {};
        if (["online", "invisible", "away"].includes(opts.personaState)) patch.personaState = opts.personaState;
        if (typeof opts.autoPause === "boolean") patch.autoPause = opts.autoPause;
        if (typeof opts.enabled === "boolean") patch.enabled = opts.enabled;
        if (typeof opts.pinned === "boolean") patch.pinned = opts.pinned;
        if (typeof opts.alias === "string") patch.alias = opts.alias.trim().slice(0, 40);
        if (typeof opts.customTitle === "string") patch.customTitle = opts.customTitle.trim().slice(0, 64);

        const updated = this.store.upsertAccount(sid, patch);
        const client = this.clients.get(sid);
        const rt = this._getRuntime(sid);
        if (client && ["farming", "paused_real_game", "scheduled_pause"].includes(rt.status)) {
            if (patch.personaState) {
                const targetPersona = this._desiredPersonaFor(updated);
                rt.effectivePersona = targetPersona;
                try {
                    client.setPersona(mapPersonaState(targetPersona));
                } catch {}
            }
            if (typeof patch.customTitle === "string" && rt.status === "farming") {
                const batch = this._getBatchForAccount(updated);
                rt.activeAppIds = this._applyGamesToClient(sid, client, updated, batch);
            }
            if (typeof patch.autoPause === "boolean") {
                const useAuto = this.store.settings.autoPauseOnRealGame && updated.autoPause;
                if (rt.blocked && useAuto) {
                    try {
                        client.gamesPlayed([]);
                    } catch {}
                    rt.activeAppIds = [];
                    rt.status = "paused_real_game";
                } else if (rt.status === "paused_real_game") {
                    const batch = this._getBatchForAccount(updated);
                    rt.activeAppIds = this._applyGamesToClient(sid, client, updated, batch);
                    rt.status = "farming";
                }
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
            this.addLog("INFO", `${acc?.alias || acc?.personaName || sid}: ${games.length} juegos detectados.`);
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
        const profile = await fetchPublicProfileData(sid);
        if (profile.games.length > 0 || profile.avatarUrl) {
            const acc = this.store.accounts[sid];
            const patch = {};
            if (profile.games.length > 0) {
                patch.detectedGames = profile.games;
                if (acc && acc.games.length === 0) {
                    patch.games = profile.games.slice(0, MAX_GAMES).map((g) => g.appid);
                }
            }
            if (profile.avatarUrl) patch.avatarUrl = profile.avatarUrl;
            this.store.upsertAccount(sid, patch);
            if (profile.games.length > 0) {
                this.addLog("INFO", `${acc?.alias || acc?.personaName || sid}: ${profile.games.length} juegos detectados (Público).`);
            }
            this._emitState();
        }
        return profile.games;
    }

    async refreshAllAccountsGames() {
        const sids = Object.keys(this.store.accounts);
        const results = await Promise.allSettled(sids.map((sid) => this.detectGames(sid)));
        let refreshed = 0;
        let totalGames = 0;
        for (const r of results) {
            if (r.status === "fulfilled") {
                refreshed += 1;
                totalGames += (r.value || []).length;
            }
        }
        this.addLog("INFO", `Biblioteca y horas recargadas para ${refreshed} cuentas.`);
        this._emitState();
        return { ok: true, refreshed, totalGames };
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

    _sanitizedSettings() {
        const s = this.store.settings;
        return {
            theme: s.theme,
            farmingMode: s.farmingMode,
            rotationBatchSize: s.rotationBatchSize,
            rotationIntervalMinutes: s.rotationIntervalMinutes,
            globalTimerEnabled: s.globalTimerEnabled,
            globalTimerMinutes: s.globalTimerMinutes,
            autoPauseOnRealGame: s.autoPauseOnRealGame,
            adaptiveResumeMinutes: s.adaptiveResumeMinutes,
            autoStart: s.autoStart,
            scheduleEnabled: s.scheduleEnabled,
            scheduleStartHour: s.scheduleStartHour,
            scheduleEndHour: s.scheduleEndHour,
            scheduleTimezoneOffset: s.scheduleTimezoneOffset,
            nightInvisibleEnabled: s.nightInvisibleEnabled,
            notifyOnError: s.notifyOnError,
            notifyOnPauseResume: s.notifyOnPauseResume,
            notifyOnSummary: s.notifyOnSummary,
            telegramChatId: s.telegramChatId,
            githubGistId: s.githubGistId,
            renderServiceId: s.renderServiceId,
            hasDiscordWebhook: this.notifier ? this.notifier.hasDiscord() : Boolean(s.discordWebhookUrl),
            hasTelegram: this.notifier ? this.notifier.hasTelegram() : Boolean(s.telegramBotToken && s.telegramChatId),
            hasGistSync: this.cloudSync ? this.cloudSync.hasGistConfig() : Boolean(s.githubGistToken),
            hasRenderSync: this.cloudSync ? this.cloudSync.hasRenderConfig() : Boolean(s.renderApiKey && s.renderServiceId),
            hasMasterKey: this.store.isMasterKeyEnabled(),
            lastSyncAt: this.cloudSync?.lastSyncAt || null,
        };
    }

    getPublicSnapshot() {
        const now = Date.now();
        const accounts = Object.values(this.store.accounts)
            .map((acc) => {
                const rt = this._getRuntime(acc.steamid);
                return {
                    steamid: acc.steamid,
                    accountName: acc.accountName,
                    personaName: acc.personaName,
                    alias: acc.alias || "",
                    pinned: Boolean(acc.pinned),
                    avatarUrl: acc.avatarUrl || "",
                    customTitle: acc.customTitle || "",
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
                    resumeRemainingSeconds:
                        rt.status === "cooldown" && rt.resumeAt
                            ? Math.max(0, Math.ceil((rt.resumeAt - now) / 1000))
                            : null,
                    reconnectRemainingSeconds:
                        rt.status === "reconnecting" && rt.reconnectAt
                            ? Math.max(0, Math.ceil((rt.reconnectAt - now) / 1000))
                            : null,
                };
            })
            .sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
                return (a.alias || a.personaName || a.steamid).localeCompare(b.alias || b.personaName || b.steamid);
            });

        let farmingAccounts = 0;
        let activeGames = 0;
        let totalFarmedSeconds = 0;
        for (const acc of accounts) {
            totalFarmedSeconds += acc.totalFarmedSeconds;
            if (acc.status === "farming") {
                farmingAccounts += 1;
                activeGames += acc.activeAppIds.length;
            }
        }

        const topMap = new Map();
        for (const p of Object.values(this.store.profiles)) {
            for (const g of p.games) {
                if (!topMap.has(g.appid)) {
                    topMap.set(g.appid, { appid: g.appid, name: g.name, totalSeconds: g.totalFarmedSeconds });
                } else {
                    topMap.get(g.appid).totalSeconds += g.totalFarmedSeconds;
                }
            }
        }
        for (const acc of accounts) {
            for (const g of acc.detectedGames || []) {
                if (!topMap.has(g.appid)) {
                    topMap.set(g.appid, { appid: g.appid, name: g.name, totalSeconds: (g.playtimeMinutes || 0) * 60 });
                }
            }
        }
        const topGames = Array.from(topMap.values())
            .sort((a, b) => b.totalSeconds - a.totalSeconds)
            .slice(0, 6);

        const sessionElapsedSeconds = this.sessionStartAt ? Math.floor((now - this.sessionStartAt) / 1000) : 0;
        const rotationRemainingSeconds =
            this.sessionStartAt && this.store.settings.farmingMode === "rotation"
                ? Math.max(0, Math.floor((this.store.settings.rotationIntervalMinutes * 60000 - (now - this.rotationLastSwitch)) / 1000))
                : null;
        const globalTimerRemainingSeconds =
            this.sessionStartAt && this.store.settings.globalTimerEnabled
                ? Math.max(0, Math.floor((this.store.settings.globalTimerMinutes * 60000 - (now - this.sessionStartAt)) / 1000))
                : null;

        return {
            accounts,
            profiles: this.store.profiles,
            activeProfile: this.store.activeProfile,
            settings: this._sanitizedSettings(),
            totalSessions: this.store.totalSessions,
            topGames,
            summary: {
                farmingAccounts,
                activeGames,
                totalAccounts: accounts.length,
                totalFarmedSeconds,
                memoryMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
                uptimeSeconds: Math.floor((now - this.bootTime) / 1000),
                sessionElapsedSeconds,
                rotationRemainingSeconds,
                globalTimerRemainingSeconds,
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
        this.store.save(false);
    }
}
