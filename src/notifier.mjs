export class Notifier {
    constructor(store, logFn) {
        this.store = store;
        this.logFn = logFn;
    }

    _getDiscordUrl() {
        return String(this.store.settings.discordWebhookUrl || process.env.DISCORD_WEBHOOK_URL || "").trim();
    }

    _getTelegramCreds() {
        const token = String(this.store.settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || "").trim();
        const chatId = String(this.store.settings.telegramChatId || process.env.TELEGRAM_CHAT_ID || "").trim();
        return { token, chatId };
    }

    hasDiscord() {
        return Boolean(this._getDiscordUrl());
    }

    hasTelegram() {
        const { token, chatId } = this._getTelegramCreds();
        return Boolean(token && chatId);
    }

    async notify(category, title, message) {
        const s = this.store.settings;
        if (category === "error" && !s.notifyOnError) return;
        if (category === "pause" && !s.notifyOnPauseResume) return;
        if (category === "summary" && !s.notifyOnSummary) return;

        await this._dispatch(title, message, category);
    }

    async sendTest() {
        const hasD = this.hasDiscord();
        const hasT = this.hasTelegram();
        if (!hasD && !hasT) {
            return { ok: false, error: "Configura primero un Webhook de Discord o Bot de Telegram." };
        }
        const results = await this._dispatch(
            "SteamFarmer v4.0",
            "Notificación de prueba recibida correctamente desde tu servidor.",
            "test"
        );
        return results.sent > 0
            ? { ok: true, sent: results.sent }
            : { ok: false, error: results.lastError || "No se pudo enviar la notificación." };
    }

    async _dispatch(title, message, category) {
        let sent = 0;
        let lastError = "";
        const colorMap = { error: 0xef4444, pause: 0xf59e0b, summary: 0x22c55e, test: 0x66c0f4 };

        const discordUrl = this._getDiscordUrl();
        if (discordUrl) {
            try {
                const resp = await fetch(discordUrl, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        embeds: [
                            {
                                title,
                                description: message,
                                color: colorMap[category] || 0x66c0f4,
                                timestamp: new Date().toISOString(),
                            },
                        ],
                    }),
                    signal: AbortSignal.timeout(6000),
                });
                if (resp.ok) sent += 1;
                else lastError = `Discord HTTP ${resp.status}`;
            } catch (err) {
                lastError = err?.message || String(err);
            }
        }

        const { token, chatId } = this._getTelegramCreds();
        if (token && chatId) {
            try {
                const url = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;
                const resp = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        chat_id: chatId,
                        text: `${title}\n${message}`,
                    }),
                    signal: AbortSignal.timeout(6000),
                });
                if (resp.ok) sent += 1;
                else lastError = `Telegram HTTP ${resp.status}`;
            } catch (err) {
                lastError = err?.message || String(err);
            }
        }

        if (lastError && this.logFn) {
            this.logFn("WARN", `Notificación: ${lastError}`);
        }
        return { sent, lastError };
    }
}
