import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { decryptStateString, encryptStateString, isEncryptedState } from "../src/crypto.mjs";
import { CloudFarmerManager, buildGamesPlayedList, getBackoffSeconds, isHourInWindow } from "../src/farmer.mjs";
import { StateStore } from "../src/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Phase 1: PWA assets exist and app.js has zero native dialogs", () => {
    for (const file of ["manifest.json", "sw.js", "icon-192.png", "icon-512.png"]) {
        assert.equal(fs.existsSync(path.join(WEB_ROOT, "public", file)), true, `Missing ${file}`);
    }
    const appJs = fs.readFileSync(path.join(WEB_ROOT, "public", "app.js"), "utf8");
    const indexHtml = fs.readFileSync(path.join(WEB_ROOT, "public", "index.html"), "utf8");
    const htmlIds = new Set([...indexHtml.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of appJs.matchAll(/getElementById\("([^"]+)"\)/g)) {
        assert.equal(htmlIds.has(m[1]), true, `Missing HTML id: ${m[1]}`);
    }
    assert.equal(/\b(alert|confirm|prompt)\s*\(/.test(appJs), false);
});

test("Phase 1: pinned accounts sort first in snapshot", () => {
    const tmpDir = fs.mkdtempSync(path.join(WEB_ROOT, "tmp_test_"));
    try {
        const store = new StateStore(tmpDir);
        store.upsertAccount("76561198000000001", { personaName: "Alpha", pinned: false }, false);
        store.upsertAccount("76561198000000002", { personaName: "Zeta", pinned: true, alias: "Main" }, false);
        const farmer = new CloudFarmerManager(store);
        const snap = farmer.getPublicSnapshot();
        farmer.shutdown();
        assert.equal(snap.accounts[0].steamid, "76561198000000002");
        assert.equal(snap.accounts[0].alias, "Main");
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Phase 2: AES-256-GCM encryption round-trip and backwards compatibility", () => {
    const sample = "eyJhY3RpdmVQcm9maWxlIjoiUHJpbmNpcGFsIn0=";
    const encrypted = encryptStateString(sample, "super-secret-master-key");
    assert.equal(isEncryptedState(encrypted), true);
    assert.equal(decryptStateString(encrypted, "super-secret-master-key"), sample);
    assert.throws(() => decryptStateString(encrypted, "wrong-key"));
    assert.throws(() => decryptStateString(encrypted, ""));
    assert.equal(decryptStateString(sample, "any-key"), sample);
});

test("Phase 3: schedule window, backoff progression, customTitle, and card priority", () => {
    assert.equal(isHourInWindow(10, 8, 18), true);
    assert.equal(isHourInWindow(20, 8, 18), false);
    assert.equal(isHourInWindow(23, 22, 6), true);
    assert.equal(isHourInWindow(4, 22, 6), true);
    assert.equal(isHourInWindow(12, 22, 6), false);

    assert.deepEqual([1, 2, 3, 4, 8].map(getBackoffSeconds), [30, 60, 120, 300, 300]);

    const listWithTitle = buildGamesPlayedList({ customTitle: "Idle Mode" }, Array.from({ length: 35 }, (_, i) => i + 1));
    assert.equal(listWithTitle.length, 32);
    assert.equal(listWithTitle[0], "Idle Mode");

    const tmpDir = fs.mkdtempSync(path.join(WEB_ROOT, "tmp_test_"));
    try {
        const store = new StateStore(tmpDir);
        store.upsertAccount("76561198000000001", {
            games: [730],
            detectedGames: [
                { appid: 730, name: "CS2", playtimeMinutes: 600 },
                { appid: 440, name: "TF2", playtimeMinutes: 40 },
                { appid: 570, name: "Dota 2", playtimeMinutes: 90 },
            ],
        }, false);
        const farmer = new CloudFarmerManager(store);
        const res = farmer.prioritizeCardDropsForAll();
        farmer.shutdown();
        assert.equal(res.updatedAccounts, 1);
        assert.deepEqual(store.accounts["76561198000000001"].games, [440, 570, 730]);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Phase 4: secrets masked in snapshot settings", () => {
    const tmpDir = fs.mkdtempSync(path.join(WEB_ROOT, "tmp_test_"));
    try {
        const store = new StateStore(tmpDir);
        store.updateSettings({
            discordWebhookUrl: "https://discord.com/api/webhooks/secret",
            telegramBotToken: "123:secret",
            telegramChatId: "999",
            githubGistToken: "ghp_secret",
        });
        const farmer = new CloudFarmerManager(store);
        const snap = farmer.getPublicSnapshot();
        farmer.shutdown();
        assert.equal("discordWebhookUrl" in snap.settings, false);
        assert.equal("telegramBotToken" in snap.settings, false);
        assert.equal("githubGistToken" in snap.settings, false);
        assert.equal(snap.settings.hasDiscordWebhook, true);
        assert.equal(snap.settings.hasTelegram, true);
        assert.equal(snap.settings.hasGistSync, true);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
