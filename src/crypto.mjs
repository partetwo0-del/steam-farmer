import crypto from "node:crypto";

const PREFIX = "SF_ENC_V1:";
const KEY_SALT = "steamfarmer-v4-salt";

export function isEncryptedState(value) {
    return String(value || "").trim().startsWith(PREFIX);
}

function deriveKey(masterKey) {
    return crypto.scryptSync(String(masterKey), KEY_SALT, 32);
}

export function encryptStateString(plainText, masterKey) {
    const key = String(masterKey || "").trim();
    if (!key) return String(plainText || "");
    const derived = deriveKey(key);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", derived, iv);
    const encrypted = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptStateString(encoded, masterKey) {
    const raw = String(encoded || "").trim();
    if (!raw.startsWith(PREFIX)) {
        return raw;
    }
    const key = String(masterKey || "").trim();
    if (!key) {
        throw new Error("El respaldo está cifrado. Configura STATE_MASTER_KEY para descifrarlo.");
    }
    try {
        const blob = Buffer.from(raw.slice(PREFIX.length), "base64");
        if (blob.length < 28) {
            throw new Error("Blob cifrado inválido.");
        }
        const iv = blob.subarray(0, 12);
        const tag = blob.subarray(12, 28);
        const ciphertext = blob.subarray(28);
        const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(key), iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return decrypted.toString("utf8");
    } catch {
        throw new Error("Clave maestra incorrecta o respaldo cifrado dañado.");
    }
}
