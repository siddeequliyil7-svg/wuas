/**
 * WUAS — Client Helper for Vercel Blob Voice Audio Uploads (/api/upload-audio)
 */

export const VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT = "/api/upload-audio";
export const VERCEL_BLOB_MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const VERCEL_BLOB_ALLOWED_AUDIO_TYPES = ["audio/mpeg", "audio/mp4", "audio/aac"];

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

function createAudioUploadError(message, code, status = null) {
    const err = new Error(message);
    err.code = code;
    if (status !== null && status !== undefined) {
        err.status = status;
        err.status_ = status;
    }
    return err;
}

function mapHttpStatusToAudioCode(status) {
    if (status === 401) return "admin/not-authenticated";
    if (status === 403) return "admin/permission-denied";
    if (status === 413) return "blob/payload-too-large";
    if (status === 415) return "blob/unsupported-type";
    if (status === 404) return "blob/endpoint-not-found";
    if (status === 503) return "blob/not-configured";
    return "blob/audio-upload-failed";
}

export async function uploadAudioViaServerApi({
    file,
    path,
    idToken,
    endpoint = VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT,
    timeoutMs = 45000,
    maxBytes = VERCEL_BLOB_MAX_AUDIO_BYTES,
    onProgress,
    fetchFn = fetch
} = {}) {
    const cleanToken = String(idToken || "").trim();
    if (!cleanToken) {
        throw createAudioUploadError(
            "Please sign in as an approved admin before uploading audio.",
            "admin/not-authenticated",
            401
        );
    }

    const cleanPath = String(path || "").trim().replace(/^\/+|\/+$/g, "");
    if (!cleanPath || cleanPath.includes("..")) {
        throw createAudioUploadError("A valid audio upload path is required.", "blob/invalid-path", 400);
    }

    if (!file || typeof file.size !== "number" || file.size <= 0) {
        throw createAudioUploadError("Choose a valid non-empty MP3, M4A, or AAC audio file.", "blob/invalid-file", 400);
    }

    const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
        ? Math.min(Number(maxBytes), VERCEL_BLOB_MAX_AUDIO_BYTES)
        : VERCEL_BLOB_MAX_AUDIO_BYTES;
    if (file.size > effectiveMaxBytes) {
        throw createAudioUploadError(
            "Audio file exceeds the 4 MB upload limit. Compress to 64–96 kbps mono MP3/AAC or paste an HTTPS audio URL.",
            "blob/payload-too-large",
            413
        );
    }

    const mime = inferAudioMimeFromFile(file);
    if (!VERCEL_BLOB_ALLOWED_AUDIO_TYPES.includes(mime)) {
        throw createAudioUploadError(
            `Unsupported audio file type (${mime || "unknown"}). Please select an MP3, M4A, or AAC file.`,
            "blob/unsupported-type",
            415
        );
    }

    const requestUrl = `${endpoint}?path=${encodeURIComponent(cleanPath)}&contentType=${encodeURIComponent(mime)}`;
    if (typeof onProgress === "function") {
        onProgress({ percent: 25, message: "Uploading voice audio..." });
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 45000;
    const timer = controller ? setTimeout(() => controller.abort(), effectiveTimeout) : null;

    try {
        const response = await fetchFn(requestUrl, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${cleanToken}`,
                "Content-Type": mime
            },
            body: file,
            signal: controller ? controller.signal : undefined
        });

        const rawText = await response.text();
        let parsed = null;
        if (rawText) {
            try {
                parsed = JSON.parse(rawText);
            } catch (_) {
                parsed = null;
            }
        }

        if (!response.ok) {
            const msg = String(parsed?.error || parsed?.message || "").trim() || `Audio upload failed (HTTP ${response.status}).`;
            throw createAudioUploadError(msg, mapHttpStatusToAudioCode(response.status), response.status);
        }

        const publicUrl = sanitizeAudioUrl(parsed?.url || parsed?.downloadUrl || "");
        if (!publicUrl || !/^https:\/\//i.test(publicUrl)) {
            throw createAudioUploadError("Server did not return a valid HTTPS audio URL.", "blob/invalid-response", 502);
        }

        if (typeof onProgress === "function") {
            onProgress({ percent: 100, message: "Audio uploaded." });
        }

        return {
            url: publicUrl,
            pathname: parsed?.pathname || cleanPath,
            contentType: parsed?.contentType || mime,
            size: Number(parsed?.size) || file.size
        };
    } catch (err) {
        if (err?.name === "AbortError") {
            throw createAudioUploadError("Audio upload timed out. Please retry on a faster connection.", "blob/upload-timeout", 408);
        }
        throw err;
    } finally {
        if (timer) clearTimeout(timer);
    }
}
