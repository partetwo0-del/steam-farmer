import fs from "node:fs";
import path from "node:path";

export class StateStore {
    constructor(dataDir) {
        this.dataDir = dataDir;
        this.statePath = path.join(dataDir, "state.json");
        this.accounts = {};
        this.load();
    }

    load() {
        if (fs.existsSync(this.statePath)) {
            try {
                const raw = JSON.parse(fs.readFileSync(this.statePath, "utf8"));
                if (raw && typeof raw.accounts === "object") {
                    this.accounts = this._normalizeAccounts(raw.accounts);
                    return;
                }
            } catch {}
        }

        const envB64 = (process.env.STEAM_STATE_B64 || "").trim();
        if (envB64) {
            try {
                const decoded = Buffer.from(envB64, "base64").toString("utf8");
                const raw = JSON.parse(decoded);
                if (raw && typeof raw.accounts === "object") {
                    this.accounts = this._normalizeAccounts(raw.accounts);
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
                        if (item?.steamid) {
                            map[String(item.steamid)] = item;
                        }
                    }
                    this.accounts = this._normalizeAccounts(map);
                    this.save();
                    return;
                }
                if (raw && typeof raw.accounts === "object") {
                    this.accounts = this._normalizeAccounts(raw.accounts);
                    this.save();
                    return;
                }
            } catch {}
        }

        this.accounts = {};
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
            normalized[steamid] = {
                steamid,
                accountName: String(acc.accountName || ""),
                personaName: String(acc.personaName || acc.accountName || steamid),
                refreshToken: String(acc.refreshToken || ""),
                personaState,
                autoPause: acc.autoPause !== false,
                enabled: acc.enabled !== false,
                games,
                detectedGames: Array.isArray(acc.detectedGames) ? acc.detectedGames : [],
                totalFarmedSeconds: Math.max(0, Number(acc.totalFarmedSeconds || 0)),
            };
        }
        return normalized;
    }

    save() {
        fs.mkdirSync(this.dataDir, { recursive: true });
        const tmpPath = `${this.statePath}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify({ accounts: this.accounts }, null, 2), "utf8");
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
        this.accounts[sid] = {
            ...existing,
            ...patch,
            steamid: sid,
        };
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

    exportBase64() {
        const compact = {};
        for (const [sid, acc] of Object.entries(this.accounts)) {
            compact[sid] = {
                steamid: acc.steamid,
                accountName: acc.accountName,
                personaName: acc.personaName,
                refreshToken: acc.refreshToken,
                personaState: acc.personaState,
                autoPause: acc.autoPause,
                enabled: acc.enabled,
                games: acc.games,
                totalFarmedSeconds: acc.totalFarmedSeconds,
            };
        }
        return Buffer.from(JSON.stringify({ accounts: compact }), "utf8").toString("base64");
    }
}
