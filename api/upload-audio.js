/**
 * WUAS — Authenticated Admin Client-Direct Voice Audio Upload Endpoint (/api/upload-audio)
 *
 * Uses @vercel/blob/client `handleUpload` so MP3/M4A/AAC files up to 20 MB upload
 * directly from the admin browser to Vercel Blob without hitting Vercel's
 * 4.5 MB serverless body-size limit.
 *
 * Security checks on `blob.generate-client-token`:
 * - Verifies caller's Firebase ID token and approved verified admin email
 * - Enforces safe `audio/` path prefix, no traversal, and matching audio extension
 * - Validates declared MIME type (MP3/M4A/AAC), magic header bytes, and 20 MB max size
 * - Keeps BLOB_READ_WRITE_TOKEN server-side only and issues short-lived scoped tokens
 *
 * On `blob.upload-completed`:
 * - `handleUpload` verifies Vercel's `x-vercel-signature` HMAC
 * - Server re-checks the uploaded blob's pathname, MIME, size, and magic header bytes
 *   and deletes the blob if validation fails
 */

import { del } from "@vercel/blob";
import { handleUpload } from "@vercel/blob/client";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    readCleanEnv,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

export const MAX_BLOB_AUDIO_BYTES = 20 * 1024 * 1024;
export const ALLOWED_BLOB_AUDIO_MIMES = new Set([
    "audio/mpeg",
    "audio/mp4",
    "audio/aac"
]);

const MAX_AUDIO_LIMIT_ERROR = "Audio file exceeds the 20 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.";

const MIME_TO_EXTENSION = {
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac"
};

const M4A_ALLOWED_BRANDS = new Set([
    "M4A ",
    "M4B ",
    "M4P ",
    "mp41",
    "mp42",
    "isom",
    "iso2",
    "iso5",
    "dash",
    "mp4a"
]);

export function normalizeAudioMimeType(rawContentType = "") {
    const base = String(rawContentType || "").split(";")[0].trim().toLowerCase();
    if (!base) return "";
    if (base === "audio/mp3" || base === "audio/x-mp3" || base === "audio/x-mpeg" || base === "audio/mpg") {
        return "audio/mpeg";
    }
    if (base === "audio/m4a" || base === "audio/x-m4a" || base === "audio/x-mp4" || base === "audio/mp4a-latm") {
        return "audio/mp4";
    }
    if (base === "audio/x-aac" || base === "audio/aacp") {
        return "audio/aac";
    }
    return base;
}

export function detectAudioMimeFromBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return "";

    // M4A / MP4 container: ....ftyp<brand>
    if (buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp") {
        const majorBrand = buffer.subarray(8, 12).toString("ascii");
        if (M4A_ALLOWED_BRANDS.has(majorBrand)) {
            return "audio/mp4";
        }
        const boxSize = Math.min(buffer.readUInt32BE(0) || 0, buffer.length, 64);
        for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
            const brand = buffer.subarray(offset, offset + 4).toString("ascii");
            if (M4A_ALLOWED_BRANDS.has(brand)) {
                return "audio/mp4";
            }
        }
        return "";
    }

    // MP3 with ID3v2 tag header ("ID3")
    if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
        return "audio/mpeg";
    }

    // ADTS AAC frame sync: 12-bit syncword 0xFFF, layer bits (bits 2..1 of byte 1) === 00
    if (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) {
        return "audio/aac";
    }

    // Raw MPEG audio frame sync (MP3): 11-bit syncword 0x7FF, version != 01 (reserved), layer != 00 (reserved)
    if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) {
        const versionBits = (buffer[1] >> 3) & 0x03;
        const layerBits = (buffer[1] >> 1) & 0x03;
        if (versionBits !== 0x01 && layerBits !== 0x00) {
            return "audio/mpeg";
        }
    }

    return "";
}

export function sanitizeBlobAudioPath(rawPath = "", contentType = "audio/mpeg") {
    const ext = MIME_TO_EXTENSION[normalizeAudioMimeType(contentType)] || ".mp3";
    const cleaned = String(rawPath || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/\/{2,}/g, "/");

    if (!cleaned) {
        return `audio/voice-${Date.now()}${ext}`;
    }
    if (cleaned.includes("..") || /[\x00-\x1f\x7f?#]/.test(cleaned)) {
        const err = new Error("Invalid audio upload path.");
        err.status = 400;
        throw err;
    }

    const safeSegments = cleaned
        .split("/")
        .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, "-"))
        .filter((seg) => seg && seg !== "." && seg !== "..");

    if (safeSegments.length === 0) {
        return `audio/voice-${Date.now()}${ext}`;
    }

    let joined = safeSegments.join("/");
    if (!joined.startsWith("audio/")) {
        joined = `audio/${joined}`;
    }
    if (/\.(?:mp3|m4a|aac)$/i.test(joined)) {
        joined = joined.replace(/\.(?:mp3|m4a|aac)$/i, ext);
    } else {
        joined = `${joined}${ext}`;
    }
    return joined;
}

function createHttpError(message, status, code = "blob/audio-upload-failed") {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
}

function parseClientAudioPayload(rawClientPayload) {
    if (typeof rawClientPayload !== "string" || !rawClientPayload.trim()) {
        throw createHttpError("Missing audio metadata payload.", 400, "blob/invalid-payload");
    }
    if (rawClientPayload.length > 2048) {
        throw createHttpError("Audio metadata payload is too large.", 400, "blob/invalid-payload");
    }
    let parsed;
    try {
        parsed = JSON.parse(rawClientPayload);
    } catch (_) {
        throw createHttpError("Malformed audio metadata payload.", 400, "blob/invalid-payload");
    }
    if (!parsed || typeof parsed !== "object") {
        throw createHttpError("Invalid audio metadata payload.", 400, "blob/invalid-payload");
    }

    const declaredMime = normalizeAudioMimeType(parsed.contentType || "");
    if (!declaredMime || !ALLOWED_BLOB_AUDIO_MIMES.has(declaredMime)) {
        throw createHttpError(
            `Unsupported audio type: ${declaredMime || "unknown"}. Allowed types: MP3, M4A, AAC.`,
            415,
            "blob/unsupported-type"
        );
    }

    const size = Number(parsed.size);
    if (!Number.isFinite(size) || size <= 0) {
        throw createHttpError("Uploaded audio file is empty or missing size.", 400, "blob/invalid-file");
    }
    if (size > MAX_BLOB_AUDIO_BYTES) {
        throw createHttpError(MAX_AUDIO_LIMIT_ERROR, 413, "blob/payload-too-large");
    }

    const headerBase64 = String(parsed.headerBase64 || "").trim();
    if (!headerBase64 || headerBase64.length > 512) {
        throw createHttpError("Missing audio header signature.", 400, "blob/invalid-file");
    }

    let headerBuffer;
    try {
        headerBuffer = Buffer.from(headerBase64, "base64");
    } catch (_) {
        throw createHttpError("Invalid audio header signature.", 400, "blob/invalid-file");
    }
    if (!headerBuffer || headerBuffer.length < 4 || headerBuffer.length > 256) {
        throw createHttpError("Invalid audio header signature.", 400, "blob/invalid-file");
    }

    const detectedMime = detectAudioMimeFromBuffer(headerBuffer);
    if (!detectedMime || !ALLOWED_BLOB_AUDIO_MIMES.has(detectedMime)) {
        throw createHttpError(
            "Selected file is not a valid MP3, M4A, or AAC audio file.",
            415,
            "blob/unsupported-type"
        );
    }
    if (detectedMime !== declaredMime) {
        throw createHttpError(
            "Audio file content does not match its declared file type. Allowed types: MP3, M4A, AAC.",
            415,
            "blob/unsupported-type"
        );
    }

    return { contentType: detectedMime, size };
}

function assertRequestedAudioPathname(pathname, expectedMime) {
    const raw = String(pathname || "").trim();
    if (!raw || raw.includes("..") || raw.includes("\\") || /[\x00-\x1f\x7f?#]/.test(raw)) {
        throw createHttpError("Invalid audio upload path.", 400, "blob/invalid-path");
    }
    if (!raw.startsWith("audio/") || raw.startsWith("audio//") || raw.includes("//")) {
        throw createHttpError("Audio uploads must be stored under the audio/ prefix.", 400, "blob/invalid-path");
    }
    const sanitized = sanitizeBlobAudioPath(raw, expectedMime);
    if (sanitized !== raw) {
        const expectedExt = MIME_TO_EXTENSION[expectedMime] || ".mp3";
        throw createHttpError(
            `Invalid audio upload path or extension. Use a safe audio/ path ending in ${expectedExt}.`,
            400,
            "blob/invalid-path"
        );
    }
    return sanitized;
}

function isLocalhostRequest(req) {
    const rawHost = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").trim();
    if (!rawHost) return false;
    return /^(?:localhost|127\.0\.0\.1|\[\:\:1\])(?::\d+)?$/i.test(rawHost);
}

function isTrustedVercelBlobUrl(rawUrl) {
    try {
        const parsed = new URL(String(rawUrl || ""));
        if (parsed.protocol !== "https:") return false;
        return parsed.hostname.endsWith(".public.blob.vercel-storage.com");
    } catch (_) {
        return false;
    }
}

export function createUploadAudioHandler({
    verifyTokenFn = verifyFirebaseIdToken,
    isApprovedAdminFn = isApprovedServerAdmin,
    readEnvFn = readCleanEnv,
    handleUploadFn = handleUpload,
    delFn = del,
    fetchFn = fetch
} = {}) {
    return async function handler(req, res) {
        applyApiSecurityHeaders(res, "POST, OPTIONS");

        if (req.method === "OPTIONS") {
            if (typeof res.end === "function" && typeof res.status === "function") {
                return res.status(204).end();
            }
            return res.status(204).json({});
        }

        if (req.method !== "POST") {
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        try {
            const body = await parseJsonRequestBody(req);
            const eventType = String(body?.type || "").trim();
            if (eventType !== "blob.generate-client-token" && eventType !== "blob.upload-completed") {
                return res.status(400).json({ error: "Invalid Vercel Blob upload event type." });
            }

            let authUser = null;
            if (eventType === "blob.generate-client-token") {
                authUser = await verifyTokenFn(req);
                if (!isApprovedAdminFn(authUser)) {
                    return res.status(403).json({
                        error: "Forbidden: Approved verified admin account is required for audio uploads."
                    });
                }
            }

            const blobToken = readEnvFn(["BLOB_READ_WRITE_TOKEN"]);
            if (!blobToken) {
                return res.status(503).json({
                    error: "Vercel Blob storage is not configured on the server (missing BLOB_READ_WRITE_TOKEN)."
                });
            }

            const attachUploadCompleted = eventType === "blob.upload-completed" || !isLocalhostRequest(req);

            const jsonResponse = await handleUploadFn({
                body,
                request: req,
                token: blobToken,
                onBeforeGenerateToken: async (pathname, clientPayload) => {
                    const { contentType } = parseClientAudioPayload(clientPayload);
                    assertRequestedAudioPathname(pathname, contentType);

                    return {
                        allowedContentTypes: [contentType],
                        maximumSizeInBytes: MAX_BLOB_AUDIO_BYTES,
                        addRandomSuffix: true,
                        cacheControlMaxAge: 31536000,
                        validUntil: Date.now() + 10 * 60 * 1000,
                        tokenPayload: JSON.stringify({
                            expectedMime: contentType,
                            uploadedBy: String(authUser?.email || authUser?.uid || "").slice(0, 120)
                        })
                    };
                },
                ...(attachUploadCompleted ? {
                    onUploadCompleted: async ({ blob, tokenPayload }) => {
                        const blobUrl = String(blob?.url || "").trim();
                        const blobPath = String(blob?.pathname || "").trim();
                        const blobMime = normalizeAudioMimeType(blob?.contentType || "");
                        let expectedMime = "";
                        try {
                            const parsedMeta = tokenPayload ? JSON.parse(tokenPayload) : null;
                            expectedMime = normalizeAudioMimeType(parsedMeta?.expectedMime || "");
                        } catch (_) {}

                        const invalidPath = !blobPath.startsWith("audio/") || !/\.(?:mp3|m4a|aac)$/i.test(blobPath) || blobPath.includes("..");
                        const invalidMime = !ALLOWED_BLOB_AUDIO_MIMES.has(blobMime) || (expectedMime && blobMime !== expectedMime);
                        if (invalidPath || invalidMime) {
                            if (blobUrl && isTrustedVercelBlobUrl(blobUrl)) {
                                await delFn(blobUrl, { token: blobToken }).catch(() => {});
                            }
                            throw createHttpError("Uploaded blob failed server audio policy checks.", 415, "blob/unsupported-type");
                        }

                        if (blobUrl && isTrustedVercelBlobUrl(blobUrl) && typeof fetchFn === "function") {
                            const rangeRes = await fetchFn(blobUrl, {
                                method: "GET",
                                headers: { Range: "bytes=0-63" }
                            });
                            if (rangeRes && rangeRes.ok) {
                                const contentRange = String(rangeRes.headers?.get?.("content-range") || "");
                                const totalMatch = contentRange.match(/\/(\d+)$/);
                                const totalSize = totalMatch ? Number(totalMatch[1]) : Number(rangeRes.headers?.get?.("content-length") || 0);
                                if (Number.isFinite(totalSize) && totalSize > MAX_BLOB_AUDIO_BYTES) {
                                    await delFn(blobUrl, { token: blobToken }).catch(() => {});
                                    throw createHttpError(MAX_AUDIO_LIMIT_ERROR, 413, "blob/payload-too-large");
                                }
                                const headBuf = Buffer.from(await rangeRes.arrayBuffer());
                                const detectedMime = detectAudioMimeFromBuffer(headBuf.subarray(0, 64));
                                if (!detectedMime || !ALLOWED_BLOB_AUDIO_MIMES.has(detectedMime) || (expectedMime && detectedMime !== expectedMime)) {
                                    await delFn(blobUrl, { token: blobToken }).catch(() => {});
                                    throw createHttpError("Uploaded audio failed magic-header verification.", 415, "blob/unsupported-type");
                                }
                            }
                        }
                    }
                } : {})
            });

            return res.status(200).json(jsonResponse);
        } catch (err) {
            const status = Number(err?.status || err?.statusCode || err?.status_) || 500;
            const rawMessage = String(err?.message || err?.error || err || "").trim();
            const message = rawMessage || (status >= 500 ? "Audio upload failed on server." : "Audio upload rejected.");
            console.error("[UploadAudio] Server upload error:", status, message);
            return res.status(status).json({
                error: message,
                message,
                code: err?.code || "blob/audio-upload-failed",
                status
            });
        }
    };
}

export default createUploadAudioHandler();
