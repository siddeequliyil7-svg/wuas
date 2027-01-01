/**
 * WUAS — Client Helper for Vercel Blob Direct Voice Audio Uploads (@vercel/blob/client)
 *
 * Uploads MP3/M4A/AAC files up to 20 MB directly to Vercel Blob using a short-lived
 * token minted by /api/upload-audio after Firebase admin authentication and
 * server-side validation.
 */

import { upload } from "@vercel/blob/client";

export const VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT = "/api/upload-audio";
export const VERCEL_BLOB_MAX_AUDIO_BYTES = 20 * 1024 * 1024;
export const VERCEL_BLOB_MULTIPART_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const VERCEL_BLOB_ALLOWED_AUDIO_TYPES = ["audio/mpeg", "audio/mp4", "audio/aac"];

const MIME_TO_EXTENSION = {
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac"
};

const MAX_AUDIO_LIMIT_ERROR = "Audio file exceeds the 20 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.";

export function normalizeAudioMimeType(rawMime = "") {
    const base = String(rawMime || "").split(";")[0].trim().toLowerCase();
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

export function inferAudioMimeFromFile(file) {
    const fromType = normalizeAudioMimeType(file?.type || "");
    if (VERCEL_BLOB_ALLOWED_AUDIO_TYPES.includes(fromType)) return fromType;
    const name = String(file?.name || "").trim().toLowerCase();
    if (name.endsWith(".mp3")) return "audio/mpeg";
    if (name.endsWith(".m4a")) return "audio/mp4";
    if (name.endsWith(".aac")) return "audio/aac";
    return fromType;
}

export function normalizeAudioUploadPath(rawPath = "", mime = "audio/mpeg") {
    const ext = MIME_TO_EXTENSION[normalizeAudioMimeType(mime)] || ".mp3";
    const cleaned = String(rawPath || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/\/{2,}/g, "/");
    if (!cleaned || cleaned.includes("..") || /[\x00-\x1f\x7f?#]/.test(cleaned)) {
        return "";
    }
    const safeSegments = cleaned
        .split("/")
        .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, "-"))
        .filter((seg) => seg && seg !== "." && seg !== "..");
    if (safeSegments.length === 0) return "";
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

export function sanitizeAudioUrl(rawUrl = "") {
    const s = String(rawUrl || "").trim();
    if (!s) return "";
    if (/^(?:javascript|vbscript|data|blob|file):/i.test(s)) return "";
    if (/^https:\/\//i.test(s)) {
        try {
            const parsed = new URL(s);
            return parsed.protocol === "https:" ? parsed.toString() : "";
        } catch (_) {
            return "";
        }
    }
    if (s.startsWith("/") && !s.startsWith("//")) return s;
    return "";
}

function uint8ToBase64(bytes) {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(bytes).toString("base64");
    }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

async function readAudioHeaderBase64(file) {
    const slice = typeof file?.slice === "function" ? file.slice(0, 64) : file;
    const arrayBuffer = await slice.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer).subarray(0, 64);
    if (bytes.length < 4) {
        throw createAudioUploadError("Choose a valid non-empty MP3, M4A, or AAC audio file.", "blob/invalid-file", 400);
    }
    return uint8ToBase64(bytes);
}

function createAudioUploadError(message, code, status = null) {
    const err = new Error(message);
    err.code = code;
    if (status !== null && status !== undefined) {
        err.status = status;
        err.status_ = status;
    }
    return err;
}

function mapErrorCode(err) {
    const status = Number(err?.status || err?.statusCode || err?.status_) || 0;
    if (status === 401) return "admin/not-authenticated";
    if (status === 403) return "admin/permission-denied";
    if (status === 413) return "blob/payload-too-large";
    if (status === 415) return "blob/unsupported-type";
    if (status === 404) return "blob/endpoint-not-found";
    if (status === 503) return "blob/not-configured";
    return err?.code || "blob/audio-upload-failed";
}

export async function uploadAudioViaServerApi({
    file,
    path,
    idToken,
    endpoint = VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT,
    timeoutMs = 180000,
    maxBytes = VERCEL_BLOB_MAX_AUDIO_BYTES,
    onProgress,
    uploadFn = upload
} = {}) {
    const cleanToken = String(idToken || "").trim();
    if (!cleanToken) {
        throw createAudioUploadError(
            "Please sign in as an approved admin before uploading audio.",
            "admin/not-authenticated",
            401
        );
    }

    if (!file || typeof file.size !== "number" || file.size <= 0) {
        throw createAudioUploadError("Choose a valid non-empty MP3, M4A, or AAC audio file.", "blob/invalid-file", 400);
    }

    const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
        ? Math.min(Number(maxBytes), VERCEL_BLOB_MAX_AUDIO_BYTES)
        : VERCEL_BLOB_MAX_AUDIO_BYTES;
    if (file.size > effectiveMaxBytes) {
        throw createAudioUploadError(MAX_AUDIO_LIMIT_ERROR, "blob/payload-too-large", 413);
    }

    const mime = inferAudioMimeFromFile(file);
    if (!VERCEL_BLOB_ALLOWED_AUDIO_TYPES.includes(mime)) {
        throw createAudioUploadError(
            `Unsupported audio file type (${mime || "unknown"}). Please select an MP3, M4A, or AAC file.`,
            "blob/unsupported-type",
            415
        );
    }

    const normalizedPath = normalizeAudioUploadPath(path, mime);
    if (!normalizedPath) {
        throw createAudioUploadError("A valid audio upload path is required.", "blob/invalid-path", 400);
    }

    const headerBase64 = await readAudioHeaderBase64(file);

    if (typeof onProgress === "function") {
        onProgress({ percent: 5, message: "Preparing direct upload..." });
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 180000;
    const timer = controller ? setTimeout(() => controller.abort(), effectiveTimeout) : null;

    try {
        const blobResult = await uploadFn(normalizedPath, file, {
            access: "public",
            handleUploadUrl: endpoint,
            contentType: mime,
            multipart: file.size > VERCEL_BLOB_MULTIPART_THRESHOLD_BYTES,
            headers: {
                Authorization: `Bearer ${cleanToken}`
            },
            clientPayload: JSON.stringify({
                contentType: mime,
                size: file.size,
                headerBase64
            }),
            abortSignal: controller ? controller.signal : undefined,
            onUploadProgress: (progressEvent) => {
                if (typeof onProgress !== "function") return;
                const pct = Number.isFinite(Number(progressEvent?.percentage))
                    ? Math.max(1, Math.min(99, Math.round(Number(progressEvent.percentage))))
                    : 50;
                onProgress({ percent: pct, message: `Uploading voice audio... ${pct}%` });
            }
        });

        const publicUrl = sanitizeAudioUrl(blobResult?.url || blobResult?.downloadUrl || "");
        if (!publicUrl || !/^https:\/\//i.test(publicUrl)) {
            throw createAudioUploadError("Vercel Blob did not return a valid HTTPS audio URL.", "blob/invalid-response", 502);
        }

        if (typeof onProgress === "function") {
            onProgress({ percent: 100, message: "Audio uploaded." });
        }

        return {
            url: publicUrl,
            pathname: blobResult?.pathname || normalizedPath,
            contentType: blobResult?.contentType || mime,
            size: file.size
        };
    } catch (err) {
        if (err?.name === "AbortError") {
            throw createAudioUploadError("Audio upload timed out. Please retry on a faster connection.", "blob/upload-timeout", 408);
        }
        const rawMessage = String(err?.message || "").trim();
        if (/too large|maximum size/i.test(rawMessage)) {
            throw createAudioUploadError(MAX_AUDIO_LIMIT_ERROR, "blob/payload-too-large", 413);
        }
        throw createAudioUploadError(
            rawMessage || "Audio upload failed. Tip: use 64–96 kbps mono MP3/AAC (max 20 MB).",
            mapErrorCode(err),
            err?.status || err?.statusCode || null
        );
    } finally {
        if (timer) clearTimeout(timer);
    }
}
