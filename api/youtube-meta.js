/**
 * WUAS — Authenticated Admin YouTube Metadata Endpoint (/api/youtube-meta)
 *
 * Strictly requires a verified Firebase ID token with email_verified == true
 * belonging to an approved admin account.
 * Fetches metadata strictly from YouTube's fixed oEmbed endpoint using a
 * canonicalized URL built from the validated videoId/playlistId (no SSRF).
 */

import {
    MAX_MEDIA_CHANNEL_LEN,
    MAX_MEDIA_TITLE_LEN,
    isSafeYouTubeThumbUrl,
    parseYouTubeUrl,
    stripHtmlAndControl
} from "../js/media-utils.js";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

function readUrlFromRequest(req, body) {
    if (body && typeof body.url === "string") {
        return body.url.trim();
    }
    if (req?.query && typeof req.query.url === "string") {
        return req.query.url.trim();
    }
    if (typeof req?.url === "string" && req.url.includes("?")) {
        try {
            const parsed = new URL(req.url, "https://nuqtha.vercel.app");
            return (parsed.searchParams.get("url") || "").trim();
        } catch (_) {}
    }
    return "";
}

export function createYouTubeMetaHandler({
    verifyTokenFn = verifyFirebaseIdToken,
    isApprovedAdminFn = isApprovedServerAdmin,
    fetchFn = fetch
} = {}) {
    return async function handler(req, res) {
        applyApiSecurityHeaders(res, "GET, POST, OPTIONS");

        if (req.method === "OPTIONS") {
            return typeof res.end === "function" ? res.status(204).end() : res.status(204).json({});
        }

        if (req.method !== "POST" && req.method !== "GET") {
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        try {
            const authUser = await verifyTokenFn(req);
            if (!authUser || authUser.emailVerified !== true || !isApprovedAdminFn(authUser)) {
                return res.status(403).json({
                    error: "Forbidden: Verified approved admin access is required."
                });
            }

            const body = req.method === "POST" ? await parseJsonRequestBody(req).catch(() => ({})) : {};
            const rawUrl = readUrlFromRequest(req, body);
            if (!rawUrl) {
                return res.status(400).json({ error: "Missing YouTube URL." });
            }

            const parsed = parseYouTubeUrl(rawUrl);
            if (!parsed.valid) {
                return res.status(400).json({ error: parsed.error || "Invalid YouTube URL." });
            }

            // Build canonical oEmbed URL strictly against www.youtube.com
            const oembedEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.oembedUrl)}&format=json`;
            let title = "";
            let channel = "";
            let thumbnailUrl = parsed.thumbnailUrl || "";
            let oembedOk = false;

            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;

            try {
                const upstream = await fetchFn(oembedEndpoint, {
                    method: "GET",
                    headers: { Accept: "application/json" },
                    signal: controller ? controller.signal : undefined
                });
                if (upstream.ok) {
                    const data = await upstream.json().catch(() => null);
                    if (data && typeof data === "object") {
                        title = stripHtmlAndControl(data.title || "", MAX_MEDIA_TITLE_LEN, "");
                        channel = stripHtmlAndControl(data.author_name || "", MAX_MEDIA_CHANNEL_LEN, "");
                        const candidateThumb = String(data.thumbnail_url || "").trim();
                        if (isSafeYouTubeThumbUrl(candidateThumb)) {
                            thumbnailUrl = candidateThumb;
                        }
                        oembedOk = true;
                    }
                }
            } catch (_) {
                // Keep safe fallback built from videoId when oEmbed is temporarily unavailable
            } finally {
                if (timer) clearTimeout(timer);
            }

            if (!thumbnailUrl && parsed.videoId) {
                thumbnailUrl = `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg`;
            }

            return res.status(200).json({
                ok: true,
                kind: parsed.kind,
                videoId: parsed.videoId || "",
                playlistId: parsed.playlistId || "",
                url: parsed.canonicalUrl,
                embedUrl: parsed.embedUrl,
                title: title || (parsed.kind === "playlist" ? "YouTube Playlist" : `YouTube Video (${parsed.videoId})`),
                channel,
                thumbnailUrl,
                oembedOk
            });
        } catch (err) {
            const status = Number(err?.status) || 500;
            if (status >= 500) {
                console.error("[YouTubeMeta] Error:", err?.message || err);
            }
            return res.status(status >= 400 && status < 600 ? status : 500).json({
                error: status === 401 ? "Authentication required." : (err?.message || "Failed to fetch YouTube metadata.")
            });
        }
    };
}

export default createYouTubeMetaHandler();
