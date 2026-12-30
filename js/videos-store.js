/**
 * WUAS — Videos Data Layer (`video_items` collection)
 *
 * Schema:
 *   videoId, url, title, channel, duration, thumbnailUrl,
 *   status ("draft" | "published"), order, createdAt, updatedAt
 *
 * Public queries strictly filter `where("status", "==", "published")`
 * to comply with Firestore security rules and keep drafts invisible.
 */

import {
    MAX_MEDIA_CHANNEL_LEN,
    MAX_MEDIA_DURATION_LEN,
    MAX_MEDIA_TITLE_LEN,
    isSafeYouTubeThumbUrl,
    parseYouTubeUrl,
    sanitizeHttpsUrl,
    stripHtmlAndControl
} from "./media-utils.js";

export const VIDEO_ITEMS_COLLECTION = "video_items";
const VIDEOS_CACHE_KEY = "wuas:videos:published:v1";
const VIDEOS_CACHE_TTL_MS = 3 * 60 * 1000;

let inFlightVideos = null;

export function normalizeVideoItem(rawDoc, docId = "") {
    if (!rawDoc || typeof rawDoc !== "object") return null;
    const id = String(docId || rawDoc.id || "").trim();
    if (!id) return null;

    const rawUrl = String(rawDoc.url || "").trim();
    const parsed = parseYouTubeUrl(rawUrl);
    const videoId = String(rawDoc.videoId || (parsed.valid ? parsed.videoId : "") || "").trim();
    const playlistId = String(rawDoc.playlistId || (parsed.valid ? parsed.playlistId : "") || "").trim();
    const safeUrl = sanitizeHttpsUrl(rawUrl) || (parsed.valid ? parsed.canonicalUrl : "");
    if (!safeUrl || (!videoId && !playlistId)) return null;

    const rawThumb = String(rawDoc.thumbnailUrl || "").trim();
    const thumbnailUrl = isSafeYouTubeThumbUrl(rawThumb)
        ? rawThumb
        : (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : "");

    const status = rawDoc.status === "draft" ? "draft" : "published";
    const orderNum = Number(rawDoc.order);

    return {
        id,
        videoId,
        playlistId,
        url: safeUrl,
        title: stripHtmlAndControl(rawDoc.title || "", MAX_MEDIA_TITLE_LEN, "Untitled Video"),
        channel: stripHtmlAndControl(rawDoc.channel || "", MAX_MEDIA_CHANNEL_LEN, ""),
        duration: stripHtmlAndControl(rawDoc.duration || "", MAX_MEDIA_DURATION_LEN, ""),
        thumbnailUrl,
        status,
        order: Number.isFinite(orderNum) ? orderNum : 0,
        createdAt: rawDoc.createdAt || null,
        updatedAt: rawDoc.updatedAt || null
    };
}

export function sortVideoItems(items = []) {
    return [...items].sort((a, b) => {
        const orderDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
        if (orderDiff !== 0) return orderDiff;
        const aTime = Date.parse(String(a.createdAt || "")) || 0;
        const bTime = Date.parse(String(b.createdAt || "")) || 0;
        if (bTime !== aTime) return bTime - aTime;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

function readCache() {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            const raw = store.getItem(VIDEOS_CACHE_KEY);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.items)) return parsed;
        } catch (_) {}
    }
    return null;
}

function writeCache(items) {
    const payload = JSON.stringify({ savedAt: Date.now(), items });
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (store) store.setItem(VIDEOS_CACHE_KEY, payload);
        } catch (_) {}
    }
}

export function clearVideosCache() {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (store) store.removeItem(VIDEOS_CACHE_KEY);
        } catch (_) {}
    }
}

export function getCachedVideos() {
    return readCache()?.items || [];
}

export async function fetchVideos({ forceRefresh = false, includeDrafts = false } = {}) {
    if (!includeDrafts) {
        const cached = readCache();
        if (!forceRefresh && cached && Date.now() - cached.savedAt < VIDEOS_CACHE_TTL_MS) {
            return cached.items.filter((v) => v.status === "published");
        }
        if (!forceRefresh && inFlightVideos) {
            const items = await inFlightVideos;
            return items.filter((v) => v.status === "published");
        }
    }

    const task = (async () => {
        const { collection, db, getDocs, query, where } = await import("../firebase-config.js");
        const colRef = collection(db, VIDEO_ITEMS_COLLECTION);
        const snap = includeDrafts
            ? await getDocs(colRef)
            : await getDocs(query(colRef, where("status", "==", "published")));
        const items = sortVideoItems(
            snap.docs
                .map((d) => normalizeVideoItem(d.data(), d.id))
                .filter(Boolean)
        );
        if (!includeDrafts) {
            writeCache(items);
        }
        return items;
    })();

    if (!includeDrafts && !forceRefresh) {
        inFlightVideos = task.finally(() => {
            if (inFlightVideos === task) inFlightVideos = null;
        });
    }

    try {
        const items = await (includeDrafts || forceRefresh ? task : inFlightVideos);
        return includeDrafts ? items : items.filter((v) => v.status === "published");
    } catch (err) {
        if (!includeDrafts) {
            const cached = getCachedVideos();
            if (cached.length > 0) return cached.filter((v) => v.status === "published");
        }
        throw err;
    }
}
