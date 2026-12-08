const GIST_FILENAME = "steamfarmer_state.b64";

export class CloudSync {
    constructor(store, logFn) {
        this.store = store;
        this.logFn = logFn;
        this._debounceTimer = null;
        this.lastSyncAt = null;
        this.lastSyncError = "";
    }

    _getGistConfig() {
        return {
            token: String(this.store.settings.githubGistToken || process.env.GITHUB_GIST_TOKEN || "").trim(),
            gistId: String(this.store.settings.githubGistId || process.env.GITHUB_GIST_ID || "").trim(),
        };
    }

    _getRenderConfig() {
        return {
            apiKey: String(this.store.settings.renderApiKey || process.env.RENDER_API_KEY || "").trim(),
            serviceId: String(this.store.settings.renderServiceId || process.env.RENDER_SERVICE_ID || "").trim(),
        };
    }

    hasGistConfig() {
        return Boolean(this._getGistConfig().token);
    }

    hasRenderConfig() {
        const { apiKey, serviceId } = this._getRenderConfig();
        return Boolean(apiKey && serviceId);
    }

    scheduleSync() {
        if (!this.hasGistConfig() && !this.hasRenderConfig()) return;
        if (this._debounceTimer) clearTimeout(this._debounceTimer);
        this._debounceTimer = setTimeout(() => {
            this.pushBackup().catch(() => {});
        }, 15000);
    }

    async pullBackupIfNeeded() {
        if (Object.keys(this.store.accounts).length > 0) return false;
        const { token, gistId } = this._getGistConfig();
        if (!token || !gistId) return false;

        try {
            const resp = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
                headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: "application/vnd.github+json",
                    "User-Agent": "SteamFarmerCloud/4.0",
                },
                signal: AbortSignal.timeout(8000),
            });
            if (!resp.ok) return false;
            const data = await resp.json();
            const content = data?.files?.[GIST_FILENAME]?.content;
            if (!content) return false;
            this.store.importBase64(content, false);
            if (this.logFn) {
                this.logFn("OK", `Respaldo restaurado automáticamente desde Gist (${Object.keys(this.store.accounts).length} cuentas).`);
            }
            return true;
        } catch (err) {
            this.lastSyncError = err?.message || String(err);
            return false;
        }
    }

    async pushBackup() {
        if (!this.hasGistConfig() && !this.hasRenderConfig()) {
            return { ok: false, error: "Configura un Token de GitHub Gist o una API Key de Render primero." };
        }

        const encoded = this.store.exportBase64();
        let syncedTargets = 0;
        let lastError = "";
        let createdGistId = "";

        const { token, gistId } = this._getGistConfig();
        if (token) {
            try {
                const url = gistId
                    ? `https://api.github.com/gists/${encodeURIComponent(gistId)}`
                    : "https://api.github.com/gists";
                const method = gistId ? "PATCH" : "POST";
                const body = {
                    description: "SteamFarmer Cloud Backup",
                    public: false,
                    files: { [GIST_FILENAME]: { content: encoded } },
                };
                const resp = await fetch(url, {
                    method,
                    headers: {
                        Authorization: `Bearer ${token}`,
                        Accept: "application/vnd.github+json",
                        "Content-Type": "application/json",
                        "User-Agent": "SteamFarmerCloud/4.0",
                    },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(8000),
                });
                if (resp.ok) {
                    const data = await resp.json();
                    if (!gistId && data?.id) {
                        createdGistId = String(data.id);
                        this.store.updateSettings({ githubGistId: createdGistId });
                    }
                    syncedTargets += 1;
                } else {
                    lastError = `Gist HTTP ${resp.status}`;
                }
            } catch (err) {
                lastError = err?.message || String(err);
            }
        }

        const { apiKey, serviceId } = this._getRenderConfig();
        if (apiKey && serviceId) {
            try {
                const url = `https://api.render.com/v1/services/${encodeURIComponent(serviceId)}/env-vars/STEAM_STATE_B64`;
                const resp = await fetch(url, {
                    method: "PUT",
                    headers: {
                        Authorization: `Bearer ${apiKey}`,
                        Accept: "application/json",
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ value: encoded }),
                    signal: AbortSignal.timeout(8000),
                });
                if (resp.ok) {
                    syncedTargets += 1;
                } else {
                    lastError = `Render API HTTP ${resp.status}`;
                }
            } catch (err) {
                lastError = err?.message || String(err);
            }
        }

        if (syncedTargets > 0) {
            this.lastSyncAt = new Date().toISOString();
            this.lastSyncError = "";
            if (this.logFn) {
                this.logFn("OK", `Respaldo sincronizado en la nube (${syncedTargets} destino/s).`);
            }
            return { ok: true, syncedTargets, gistId: createdGistId || gistId };
        }

        this.lastSyncError = lastError || "Error de sincronización.";
        if (this.logFn) {
            this.logFn("WARN", `Auto-respaldo: ${this.lastSyncError}`);
        }
        return { ok: false, error: this.lastSyncError };
    }
}
