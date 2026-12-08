import fs from "node:fs";
import path from "node:path";

const DEFAULT_SETTINGS = {
    theme: "steam_dark",
    farmingMode: "simultaneous",
    rotationBatchSize: 1,
    rotationIntervalMinutes: 30,
    globalTimerEnabled: false,
    globalTimerMinutes: 120,
    autoPauseOnRealGame: true,
    adaptiveResumeMinutes: 3,
    autoStart: true,
};

const DEFAULT_PROFILE_GAMES = [
    { appid: 730, name: "Counter-Strike 2", enabled: true, targetHours: 0, totalFarmedSeconds: 0 },
    { appid: 440, name: "Team Fortress 2", enabled: true, targetHours: 0, totalFarmedSeconds: 0 },
    { appid: 570, name: "Dota 2", enabled: true, targetHours: 0, totalFarmedSeconds: 0 },
];

export class StateStore {
    constructor(dataDir) {
        this.dataDir = dataDir;
        this.statePath = path.join(dataDir, "state.json");
        this.accounts = {};
        this.profiles = {};
        this.activeProfile = "Principal";
        this.settings = { ...DEFAULT_SETTINGS };
        this.totalSessions = 0;
        this.load();
    }

    load() {
        if (fs.existsSync(this.statePath)) {
            try {
                const raw = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
                if (raw && typeof raw === "object") {
                    this._applyRaw(raw);
                    return;
                }
            } catch {}
        }

        const envB64 = (process.env.STEAM_STATE_B64 || "").trim();
        if (envB64) {
            try {
                const decoded = Buffer.from(envB64, "base64").toString("utf8");
                const raw = JSON.parse(decoded);
                if (raw && typeof raw === "object") {
                    this._applyRaw(raw);
                    this.save();
                    return;
                }
            } catch {}
        }

        const envJson = (process.env.STEAM_ACCOUNTS_JSON || "").trim();
        if (envJson) {
            try {
                const raw = JSON.parse(envJson);
                if (Array.isArray(raw)) {
                    const map = {};
                    for (const item of raw) {
                        if (item?.steamid) map[String(item.steamid)] = item;
                    }
                    this._applyRaw({ accounts: map });
                    this.save();
                    return;
                }
                if (raw && typeof raw === "object") {
                    this._applyRaw(raw);
                    this.save();
                    return;
                }
            } catch {}
        }

        this._applyRaw({});
    }

    _applyRaw(raw) {
        this.accounts = this._normalizeAccounts(raw.accounts || {});
        this.profiles = this._normalizeProfiles(raw.profiles || {});
        if (Object.keys(this.profiles).length === 0) {
            this.profiles = {
                Principal: {
                    name: "Principal",
                    games: DEFAULT_PROFILE_GAMES.map((g) => ({ ...g })),
                },
            };
        }
        const active = String(raw.activeProfile || "Principal");
        this.activeProfile = this.profiles[active] ? active : Object.keys(this.profiles)[0];

        const s = raw.settings || {};
        this.settings = {
            theme: ["steam_dark", "midnight_oled", "cyber_slate"].includes(s.theme) ? s.theme : "steam_dark",
            farmingMode: ["simultaneous", "rotation"].includes(s.farmingMode) ? s.farmingMode : "simultaneous",
            rotationBatchSize: Math.max(1, Math.min(32, Number(s.rotationBatchSize || 1))),
            rotationIntervalMinutes: Math.max(1, Math.min(1440, Number(s.rotationIntervalMinutes || 30))),
            globalTimerEnabled: Boolean(s.globalTimerEnabled),
            globalTimerMinutes: Math.max(5, Math.min(10080, Number(s.globalTimerMinutes || 120))),
            autoPauseOnRealGame: s.autoPauseOnRealGame !== false,
            adaptiveResumeMinutes: Math.max(0, Math.min(60, Number(s.adaptiveResumeMinutes ?? 3))),
            autoStart: s.autoStart !== false,
        };
        this.totalSessions = Math.max(0, Number(raw.totalSessions || 0));
    }

    _normalizeAccounts(rawAccounts) {
        const normalized = {};
        for (const [sid, acc] of Object.entries(rawAccounts || {})) {
            if (!acc || typeof acc !== "object") continue;
            const steamid = String(acc.steamid || sid);
            const personaState = ["online", "invisible", "away"].includes(acc.personaState)
                ? acc.personaState
                : "online";
            const games = Array.isArray(acc.games)
                ? [...new Set(acc.games.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 32)
                : [];
            const detectedGames = Array.isArray(acc.detectedGames)
                ? acc.detectedGames.map((g) => {
                    if (Array.isArray(g)) {
                        return {
                            appid: Number(g[0]),
                            name: String(g[1] || `Juego ${g[0]}`),
                            playtimeMinutes: Number(g[2] || 0),
                            source: String(g[3] || "Steam"),
                        };
                    }
                    return {
                        appid: Number(g?.appid || 0),
                        name: String(g?.name || `Juego ${g?.appid || 0}`),
                        playtimeMinutes: Number(g?.playtimeMinutes ?? g?.playtime_minutes ?? 0),
                        source: String(g?.source || "Steam"),
                    };
                }).filter((g) => g.appid > 0)
                : [];
            normalized[steamid] = {
                steamid,
                accountName: String(acc.accountName || ""),
                personaName: String(acc.personaName || acc.accountName || steamid),
                refreshToken: String(acc.refreshToken || ""),
                personaState,
                autoPause: acc.autoPause !== false,
                enabled: acc.enabled !== false,
                games,
                detectedGames,
                totalFarmedSeconds: Math.max(0, Number(acc.totalFarmedSeconds || 0)),
            };
        }
        return normalized;
    }

    _normalizeProfiles(rawProfiles) {
        const out = {};
        for (const [name, pdata] of Object.entries(rawProfiles || {})) {
            if (!pdata || typeof pdata !== "object") continue;
            const seen = new Set();
            const games = [];
            for (const g of pdata.games || []) {
                const aid = Number(g?.appid);
                if (!Number.isInteger(aid) || aid <= 0 || seen.has(aid)) continue;
                seen.add(aid);
                games.push({
                    appid: aid,
                    name: String(g.name || `Juego ${aid}`),
                    enabled: g.enabled !== false,
                    targetHours: Math.max(0, Number(g.targetHours || 0)),
                    totalFarmedSeconds: Math.max(0, Number(g.totalFarmedSeconds || 0)),
                });
                if (games.length >= 32) break;
            }
            out[String(name)] = { name: String(name), games };
        }
        return out;
    }

    save() {
        fs.mkdirSync(this.dataDir, { recursive: true });
        const tmpPath = `${this.statePath}.tmp`;
        const payload = {
            version: 4,
            activeProfile: this.activeProfile,
            totalSessions: this.totalSessions,
            settings: this.settings,
            profiles: this.profiles,
            accounts: this.accounts,
        };
        fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
        fs.renameSync(tmpPath, this.statePath);
    }

    upsertAccount(steamid, patch) {
        const sid = String(steamid);
        const existing = this.accounts[sid] || {
            steamid: sid,
            accountName: "",
            personaName: sid,
            refreshToken: "",
            personaState: "online",
            autoPause: true,
            enabled: true,
            games: [],
            detectedGames: [],
            totalFarmedSeconds: 0,
        };
        this.accounts[sid] = { ...existing, ...patch, steamid: sid };
        this.save();
        return this.accounts[sid];
    }

    removeAccount(steamid) {
        const sid = String(steamid);
        if (this.accounts[sid]) {
            delete this.accounts[sid];
            this.save();
            return true;
        }
        return false;
    }

    getActiveProfile() {
        return this.profiles[this.activeProfile];
    }

    setActiveProfile(name) {
        if (!this.profiles[name]) return false;
        this.activeProfile = name;
        this.save();
        return true;
    }

    createProfile(name) {
        const cleaned = String(name || "").trim();
        if (!cleaned) return { ok: false, error: "El nombre no puede estar vacío." };
        if (this.profiles[cleaned]) return { ok: false, error: "Ya existe un perfil con ese nombre." };
        this.profiles[cleaned] = { name: cleaned, games: [] };
        this.activeProfile = cleaned;
        this.save();
        return { ok: true, name: cleaned };
    }

    duplicateProfile(sourceName, newName) {
        const cleaned = String(newName || "").trim();
        if (!this.profiles[sourceName]) return { ok: false, error: "Perfil origen no encontrado." };
        if (!cleaned) return { ok: false, error: "El nombre no puede estar vacío." };
        if (this.profiles[cleaned]) return { ok: false, error: "Ya existe un perfil con ese nombre." };
        this.profiles[cleaned] = {
            name: cleaned,
            games: this.profiles[sourceName].games.map((g) => ({ ...g, totalFarmedSeconds: 0 })),
        };
        this.activeProfile = cleaned;
        this.save();
        return { ok: true, name: cleaned };
    }

    renameProfile(oldName, newName) {
        const cleaned = String(newName || "").trim();
        if (!this.profiles[oldName]) return { ok: false, error: "Perfil no encontrado." };
        if (!cleaned) return { ok: false, error: "El nombre no puede estar vacío." };
        if (cleaned === oldName) return { ok: true, name: cleaned };
        if (this.profiles[cleaned]) return { ok: false, error: "Ya existe un perfil con ese nombre." };
        const rebuilt = {};
        for (const [k, v] of Object.entries(this.profiles)) {
            if (k === oldName) {
                rebuilt[cleaned] = { ...v, name: cleaned };
            } else {
                rebuilt[k] = v;
            }
        }
        this.profiles = rebuilt;
        if (this.activeProfile === oldName) this.activeProfile = cleaned;
        this.save();
        return { ok: true, name: cleaned };
    }

    deleteProfile(name) {
        if (!this.profiles[name]) return { ok: false, error: "Perfil no encontrado." };
        if (Object.keys(this.profiles).length <= 1) {
            return { ok: false, error: "No puedes eliminar el único perfil existente." };
        }
        delete this.profiles[name];
        if (this.activeProfile === name) {
            this.activeProfile = Object.keys(this.profiles)[0];
        }
        this.save();
        return { ok: true };
    }

    addProfileGame(appid, name = "") {
        const aid = Number(appid);
        const profile = this.getActiveProfile();
        if (!Number.isInteger(aid) || aid <= 0) return { ok: false, error: "AppID inválido." };
        if (profile.games.some((g) => g.appid === aid)) {
            return { ok: false, error: "Este juego ya está en el perfil." };
        }
        if (profile.games.length >= 32) {
            return { ok: false, error: "Límite de 32 juegos por perfil." };
        }
        profile.games.push({
            appid: aid,
            name: name || `Juego ${aid}`,
            enabled: true,
            targetHours: 0,
            totalFarmedSeconds: 0,
        });
        this.save();
        return { ok: true };
    }

    removeProfileGame(appid) {
        const aid = Number(appid);
        const profile = this.getActiveProfile();
        const before = profile.games.length;
        profile.games = profile.games.filter((g) => g.appid !== aid);
        if (profile.games.length !== before) {
            this.save();
            return true;
        }
        return false;
    }

    toggleProfileGame(appid, enabled) {
        const aid = Number(appid);
        for (const g of this.getActiveProfile().games) {
            if (g.appid === aid) {
                g.enabled = Boolean(enabled);
                this.save();
                return true;
            }
        }
        return false;
    }

    setAllProfileGamesEnabled(enabled) {
        for (const g of this.getActiveProfile().games) {
            g.enabled = Boolean(enabled);
        }
        this.save();
    }

    setProfileGameTarget(appid, hours) {
        const aid = Number(appid);
        for (const g of this.getActiveProfile().games) {
            if (g.appid === aid) {
                g.targetHours = Math.max(0, Number(hours) || 0);
                this.save();
                return true;
            }
        }
        return false;
    }

    clearProfileGames() {
        this.getActiveProfile().games = [];
        this.save();
    }

    updateSettings(patch) {
        this._applyRaw({
            accounts: this.accounts,
            profiles: this.profiles,
            activeProfile: this.activeProfile,
            totalSessions: this.totalSessions,
            settings: { ...this.settings, ...patch },
        });
        this.save();
        return this.settings;
    }

    importBase64(b64String, merge = false) {
        const decoded = Buffer.from(String(b64String || "").trim(), "base64").toString("utf8");
        const raw = JSON.parse(decoded);
        if (!raw || typeof raw !== "object" || typeof raw.accounts !== "object") {
            throw new Error("Formato de respaldo inválido.");
        }
        if (merge) {
            const incomingAccounts = this._normalizeAccounts(raw.accounts || {});
            for (const [sid, acc] of Object.entries(incomingAccounts)) {
                const prev = this.accounts[sid];
                if (prev) {
                    this.accounts[sid] = {
                        ...prev,
                        ...acc,
                        refreshToken: acc.refreshToken || prev.refreshToken,
                        games: acc.games.length ? acc.games : prev.games,
                        detectedGames: acc.detectedGames.length ? acc.detectedGames : prev.detectedGames,
                        totalFarmedSeconds: Math.max(prev.totalFarmedSeconds, acc.totalFarmedSeconds),
                    };
                } else {
                    this.accounts[sid] = acc;
                }
            }
            const incomingProfiles = this._normalizeProfiles(raw.profiles || {});
            for (const [pname, prof] of Object.entries(incomingProfiles)) {
                if (!this.profiles[pname]) {
                    this.profiles[pname] = prof;
                }
            }
            this.save();
            return;
        }
        this._applyRaw(raw);
        this.save();
    }

    exportBase64() {
        const compactAccounts = {};
        for (const [sid, acc] of Object.entries(this.accounts)) {
            compactAccounts[sid] = {
                steamid: acc.steamid,
                accountName: acc.accountName,
                personaName: acc.personaName,
                refreshToken: acc.refreshToken,
                personaState: acc.personaState,
                autoPause: acc.autoPause,
                enabled: acc.enabled,
                games: acc.games,
                detectedGames: (acc.detectedGames || []).slice(0, 150).map((g) => [
                    g.appid,
                    g.name,
                    g.playtimeMinutes || 0,
                    g.source || "Steam",
                ]),
                totalFarmedSeconds: acc.totalFarmedSeconds,
            };
        }
        const compact = {
            activeProfile: this.activeProfile,
            totalSessions: this.totalSessions,
            settings: this.settings,
            profiles: this.profiles,
            accounts: compactAccounts,
        };
        return Buffer.from(JSON.stringify(compact), "utf8").toString("base64");
    }
}
