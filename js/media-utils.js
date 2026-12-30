/**
 * WUAS — Shared Pure Media, URL Validation & YouTube Helpers
 * Zero browser/Firebase dependencies so Node API routes, tests, and browser UI share one source of truth.
 */

export const MAX_MEDIA_TITLE_LEN = 200;
export const MAX_MEDIA_DESC_LEN = 500;
export const MAX_MEDIA_CHANNEL_LEN = 120;
export const MAX_MEDIA_DURATION_LEN = 32;
export const MAX_MEDIA_URL_LEN = 1000;

const ALLOWED_YT_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
    "www.youtu.be"
]);

const ALLOWED_TELEGRAM_HOSTS = new Set([
    "t.me",
    "www.t.me",
    "telegram.me",
    "www.telegram.me",
    "telegram.dog",
    "www.telegram.dog"
]);

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST_ID_RE = /^[A-Za-z0-9_-]{10,64}$/;

export function stripHtmlAndControl(value, maxLen = 200, fallback = "") {
    if (value === null || value === undefined) return fallback;
    let out = String(value);
    // Remove script/style blocks completely first
    out = out.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
    // Strip remaining HTML tags
    out = out.replace(/<[^>]*>/g, "");
    // Remove ASCII control characters except standard space
    out = out.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
    // Normalize whitespace
    out = out.replace(/\s+/g, " ").trim();
    if (!out) return fallback;
    return out.length > maxLen ? out.slice(0, maxLen).trim() : out;
}

export function isSafeHttpsUrl(rawUrl, maxLen = MAX_MEDIA_URL_LEN) {
    if (typeof rawUrl !== "string") return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > maxLen) return false;
    if (/[\s<>"'`\x00-\x1f\x7f]/.test(trimmed)) return false;
    if (!/^https:\/\//i.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:") return false;
        if (!parsed.hostname || !parsed.hostname.includes(".")) return false;
        if (parsed.username || parsed.password) return false;
        return true;
    } catch (_) {
        return false;
    }
}

export function sanitizeHttpsUrl(rawUrl, maxLen = MAX_MEDIA_URL_LEN) {
    if (!isSafeHttpsUrl(rawUrl, maxLen)) return "";
    try {
        const parsed = new URL(rawUrl.trim());
        const href = parsed.href;
        return href.length <= maxLen ? href : "";
    } catch (_) {
        return "";
    }
}

export function isSafeYouTubeThumbUrl(rawUrl) {
    const clean = sanitizeHttpsUrl(rawUrl, 500);
    if (!clean) return false;
    try {
        const host = new URL(clean).hostname.toLowerCase();
        return host === "i.ytimg.com" || host === "img.youtube.com" || host === "i9.ytimg.com";
    } catch (_) {
        return false;
    }
}

export function isTelegramHttpsUrl(rawUrl) {
    const clean = sanitizeHttpsUrl(rawUrl);
    if (!clean) return false;
    try {
        const host = new URL(clean).hostname.toLowerCase();
        return ALLOWED_TELEGRAM_HOSTS.has(host);
    } catch (_) {
        return false;
    }
}

export function parseYouTubeUrl(rawUrl) {
    const clean = sanitizeHttpsUrl(rawUrl);
    if (!clean) {
        return {
            valid: false,
            error: "Link must start with https:// and be a valid URL."
        };
    }

    let parsed;
    try {
        parsed = new URL(clean);
    } catch (_) {
        return { valid: false, error: "Invalid URL format." };
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YT_HOSTS.has(host)) {
        return { valid: false, error: "URL must be a YouTube link (youtube.com or youtu.be)." };
    }

    const pathname = parsed.pathname || "/";
    const listParam = (parsed.searchParams.get("list") || "").trim();
    const playlistId = YT_LIST_ID_RE.test(listParam) ? listParam : "";

    let videoId = "";
    if (host === "youtu.be" || host === "www.youtu.be") {
        const seg = pathname.replace(/^\/+/, "").split("/")[0] || "";
        if (YT_ID_RE.test(seg)) videoId = seg;
    } else if (pathname === "/watch" || pathname === "/watch/") {
        const vParam = (parsed.searchParams.get("v") || "").trim();
        if (YT_ID_RE.test(vParam)) videoId = vParam;
    } else {
        const segMatch = pathname.match(/^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i);
        if (segMatch && YT_ID_RE.test(segMatch[1])) {
            videoId = segMatch[1];
        }
    }

    if (videoId) {
        return {
            valid: true,
            kind: "video",
            videoId,
            playlistId,
            canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
            oembedUrl: `https://www.youtube.com/watch?v=${videoId}`,
            embedUrl: playlistId
                ? `https://www.youtube-nocookie.com/embed/${videoId}?list=${encodeURIComponent(playlistId)}&autoplay=1&rel=0&modestbranding=1`
                : `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1`,
            thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
        };
    }

    if (playlistId && (pathname.startsWith("/playlist") || pathname.startsWith("/embed/videoseries"))) {
        return {
            valid: true,
            kind: "playlist",
            videoId: "",
            playlistId,
            canonicalUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
            oembedUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
            embedUrl: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(playlistId)}&autoplay=1&rel=0`,
            thumbnailUrl: ""
        };
    }

    return {
        valid: false,
        error: "Could not find a valid YouTube video or playlist ID in this URL."
    };
}

export function extractYouTubeVideoId(rawUrl) {
    const parsed = parseYouTubeUrl(rawUrl);
    return parsed.valid ? (parsed.videoId || "") : "";
}

export function extractYouTubePlaylistId(rawUrl) {
    const parsed = parseYouTubeUrl(rawUrl);
    return parsed.valid ? (parsed.playlistId || "") : "";
}

export function detectMediaLinkType(rawUrl) {
    const yt = parseYouTubeUrl(rawUrl);
    if (yt.valid) return "youtube";
    if (isTelegramHttpsUrl(rawUrl)) return "telegram";
    if (isSafeHttpsUrl(rawUrl)) return "link";
    return "";
}

export function buildMediaSlug(title, fallbackPrefix = "dars") {
    const raw = stripHtmlAndControl(title, 120, "")
        .normalize("NFC")
        .toLowerCase();
    // Preserve Malayalam/Unicode word chars, digits, and Latin letters; replace separators with hyphens
    let slug = raw
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 72);
    if (!slug) {
        slug = `${fallbackPrefix}-${Date.now().toString(36)}`;
    }
    return slug;
}

/**
 * Parses bulk lines supporting either:
 *   https://youtu.be/abc123def45
 * or:
 *   My Class Title | https://t.me/channel/123
 */
export function parseBulkMediaLines(rawText = "") {
    const lines = String(rawText || "").split(/\r?\n/);
    const entries = [];
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) continue;
        const pipeIdx = line.indexOf("|");
        if (pipeIdx !== -1) {
            const title = stripHtmlAndControl(line.slice(0, pipeIdx), MAX_MEDIA_TITLE_LEN, "");
            const url = line.slice(pipeIdx + 1).trim();
            entries.push({ lineNumber: i + 1, rawLine: line, title, url });
        } else {
            entries.push({ lineNumber: i + 1, rawLine: line, title: "", url: line });
        }
    }
    return entries;
}
