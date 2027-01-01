/**
 * WUAS — Authenticated Admin Voice Audio Upload Endpoint (/api/upload-audio)
 *
 * Verifies the caller's Firebase ID token and approved admin email, enforces
 * MP3/M4A/AAC MIME + magic-byte validation and a 4 MB serverless limit
 * (under Vercel's 4.5 MB payload cap), and uploads public audio assets to
 * Vercel Blob via @vercel/blob.
 */

import { put } from "@vercel/blob";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    readCleanEnv,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

export const MAX_BLOB_AUDIO_BYTES = 4 * 1024 * 1024;
export const ALLOWED_BLOB_AUDIO_MIMES = new Set([
    "audio/mpeg",
    "audio/mp4",
    "audio/aac"
]);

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
        // Check compatible brands list within ftyp box size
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
    // Strip any non-audio trailing extension and force validated audio extension
    if (/\.(?:mp3|m4a|aac)$/i.test(joined)) {
        joined = joined.replace(/\.(?:mp3|m4a|aac)$/i, ext);
    } else {
        joined = `${joined}${ext}`;
    }
    return joined;
}

function getQueryParam(req, name) {
    if (req?.query && typeof req.query[name] === "string") {
        return req.query[name];
    }
    if (typeof req?.url === "string" && req.url.includes("?")) {
        try {
            const parsed = new URL(req.url, "https://wuas-live.vercel.app");
            return parsed.searchParams.get(name) || "";
        } catch (_) {}
    }
    return "";
}

async function readBinaryBodyWithLimit(req, maxBytes = MAX_BLOB_AUDIO_BYTES) {
    const tooLargeErr = () => {
        const err = new Error("Audio file exceeds the 4 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.");
        err.status = 413;
        return err;
    };

    if (Buffer.isBuffer(req?.body)) {
        if (req.body.length > maxBytes) throw tooLargeErr();
        return req.body;
    }
    if (req?.body instanceof Uint8Array || req?.body instanceof ArrayBuffer) {
        const buf = Buffer.from(req.body);
        if (buf.length > maxBytes) throw tooLargeErr();
        return buf;
    }
    if (typeof req?.body === "string") {
        const buf = Buffer.from(req.body, "utf8");
        if (buf.length > maxBytes) throw tooLargeErr();
        return buf;
    }
    if (req && typeof req[Symbol.asyncIterator] === "function") {
        const chunks = [];
        let totalBytes = 0;
        for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > maxBytes) throw tooLargeErr();
            chunks.push(buf);
        }
        return Buffer.concat(chunks);
    }
    return Buffer.alloc(0);
}

async function extractAudioPayload(req, maxBytes = MAX_BLOB_AUDIO_BYTES) {
    const contentLengthHeader = Number(req?.headers?.["content-length"]);
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
        const err = new Error("Audio file exceeds the 4 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.");
        err.status = 413;
        throw err;
    }

    const rawContentTypeHeader = String(req?.headers?.["content-type"] || "");
    const headerContentType = normalizeAudioMimeType(rawContentTypeHeader);

    if (headerContentType === "application/json" || (req?.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) && !(req.body instanceof Uint8Array))) {
        const body = await parseJsonRequestBody(req);
        const rawAudio = String(body.dataUrl || body.audio || body.base64 || "").trim();
        const rawPath = String(body.path || getQueryParam(req, "path") || "").trim();
        let declaredType = normalizeAudioMimeType(body.contentType || getQueryParam(req, "contentType") || "");

        if (!rawAudio) {
            const err = new Error("Missing audio payload.");
            err.status = 400;
            throw err;
        }

        let base64Part = rawAudio;
        const dataUrlMatch = rawAudio.match(/^data:([^;]+);base64,(.+)$/is);
        if (rawAudio.startsWith("data:")) {
            if (!dataUrlMatch) {
                const err = new Error("Malformed audio data URI.");
                err.status = 400;
                throw err;
            }
            declaredType = normalizeAudioMimeType(dataUrlMatch[1]) || declaredType;
            base64Part = dataUrlMatch[2];
        }

        const cleanBase64 = base64Part.replace(/\s+/g, "");
        if (cleanBase64.length > Math.ceil((maxBytes * 4) / 3) + 16) {
            const err = new Error("Audio file exceeds the 4 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.");
            err.status = 413;
            throw err;
        }

        const buffer = Buffer.from(cleanBase64, "base64");
        if (buffer.length > maxBytes) {
            const err = new Error("Audio file exceeds the 4 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.");
            err.status = 413;
            throw err;
        }
        return { buffer, declaredType, rawPath };
    }

    const buffer = await readBinaryBodyWithLimit(req, maxBytes);
    const rawPath = getQueryParam(req, "path");
    const declaredType =
        (headerContentType && headerContentType !== "application/octet-stream" ? headerContentType : "") ||
        normalizeAudioMimeType(getQueryParam(req, "contentType"));

    return { buffer, declaredType, rawPath };
}

export function createUploadAudioHandler({
    verifyTokenFn = verifyFirebaseIdToken,
    isApprovedAdminFn = isApprovedServerAdmin,
    readEnvFn = readCleanEnv,
    putFn = put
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
            const authUser = await verifyTokenFn(req);
            if (!isApprovedAdminFn(authUser)) {
                return res.status(403).json({
                    error: "Forbidden: Approved verified admin account is required for audio uploads."
                });
            }

            const blobToken = readEnvFn(["BLOB_READ_WRITE_TOKEN"]);
            if (!blobToken) {
                return res.status(503).json({
                    error: "Vercel Blob storage is not configured on the server (missing BLOB_READ_WRITE_TOKEN)."
                });
            }

            const { buffer, declaredType, rawPath } = await extractAudioPayload(req, MAX_BLOB_AUDIO_BYTES);
            if (!buffer || buffer.length === 0) {
                return res.status(400).json({ error: "Uploaded audio file is empty." });
            }

            if (declaredType && !ALLOWED_BLOB_AUDIO_MIMES.has(declaredType)) {
                return res.status(415).json({
                    error: `Unsupported audio type: ${declaredType}. Allowed types: MP3, M4A, AAC.`
                });
            }

            const detectedMime = detectAudioMimeFromBuffer(buffer);
            if (!detectedMime || !ALLOWED_BLOB_AUDIO_MIMES.has(detectedMime)) {
                return res.status(415).json({
                    error: "Uploaded file is not a valid MP3, M4A, or AAC audio file."
                });
            }

            const finalContentType = detectedMime;
            const blobPath = sanitizeBlobAudioPath(rawPath, finalContentType);
            const blobResult = await putFn(blobPath, buffer, {
                access: "public",
                contentType: finalContentType,
                addRandomSuffix: true,
                cacheControlMaxAge: 31536000,
                token: blobToken
            });

            const publicUrl = String(
                blobResult?.url ||
                blobResult?.downloadUrl ||
                blobResult?.downloadURL ||
                blobResult?.blob?.url ||
                blobResult?.blob?.downloadUrl ||
                blobResult?.data?.url ||
                blobResult?.data?.downloadUrl ||
                ""
            ).trim();

            if (!/^https:\/\//i.test(publicUrl)) {
                throw new Error("Vercel Blob audio upload did not return a public HTTPS URL.");
            }

            return res.status(200).json({
                success: true,
                url: publicUrl,
                downloadUrl: String(blobResult?.downloadUrl || blobResult?.downloadURL || publicUrl).trim(),
                pathname: blobResult?.pathname || blobPath,
                contentType: finalContentType,
                size: buffer.length
            });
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
