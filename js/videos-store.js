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

import { getActiveCacheProjectId } from "./firestore-cache.js";

export const VIDEO_ITEMS_COLLECTION = "video_items";
const VIDEOS_CACHE_KEY = "wuas:videos:published:v2";
const LEGACY_VIDEOS_CACHE_KEYS = ["wuas:videos:published:v1"];
const VIDEOS_CACHE_TTL_MS = 3 * 60 * 1000;

let inFlightVideos = null;

function toTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val?.toMillis === "function") {
        const ms = val.toMillis();
        return Number.isFinite(ms) ? ms : 0;
    }
    if (typeof val?.seconds === "number" && Number.isFinite(val.seconds)) {
        return val.seconds * 1000;
    }
    const parsed = Date.parse(String(val));
    return Number.isFinite(parsed) ? parsed : 0;
}

function getEffectiveSortOrder(item) {
    if (!item || item.sortOrderSet === false) return Number.POSITIVE_INFINITY;
    const raw = item.order;
    if (raw === undefined || raw === null || raw === "") return Number.POSITIVE_INFINITY;
    const num = Number(raw);
    return Number.isFinite(num) ? num : Number.POSITIVE_INFINITY;
}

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
    const hasExplicitOrder = rawDoc.order !== undefined && rawDoc.order !== null && rawDoc.order !== "" && Number.isFinite(Number(rawDoc.order));
    const orderNum = hasExplicitOrder ? Number(rawDoc.order) : 0;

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
        order: orderNum,
        sortOrderSet: hasExplicitOrder,
        createdAt: rawDoc.createdAt || null,
        updatedAt: rawDoc.updatedAt || null
    };
}

export function sortVideoItems(items = []) {
    return [...items].sort((a, b) => {
        const aOrder = getEffectiveSortOrder(a);
        const bOrder = getEffectiveSortOrder(b);
        if (aOrder !== bOrder) return aOrder - bOrder;
        const aTime = toTimestampMs(a.createdAt);
        const bTime = toTimestampMs(b.createdAt);
        if (aTime !== bTime && aTime > 0 && bTime > 0) return aTime - bTime;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

function purgeLegacyVideoKeys(store) {
    if (!store || typeof store.removeItem !== "function") return;
    LEGACY_VIDEOS_CACHE_KEYS.forEach((k) => {
        try { store.removeItem(k); } catch (_) {}
    });
}

function readCache({ allowExpired = false } = {}) {
    const activeProjectId = getActiveCacheProjectId();
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyVideoKeys(store);
            const raw = store.getItem(VIDEOS_CACHE_KEY);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.items)) continue;
            if (activeProjectId && parsed.projectId !== activeProjectId) {
                try { store.removeItem(VIDEOS_CACHE_KEY); } catch (_) {}
                continue;
            }
            if (!allowExpired && (!parsed.savedAt || Date.now() - Number(parsed.savedAt) >= VIDEOS_CACHE_TTL_MS)) {
                continue;
            }
            return parsed;
        } catch (_) {}
    }
    return null;
}

function writeCache(items, projectId = "") {
    const resolvedProjectId = String(projectId || getActiveCacheProjectId() || "").trim();
    const payload = JSON.stringify({ savedAt: Date.now(), projectId: resolvedProjectId, items });
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyVideoKeys(store);
            store.setItem(VIDEOS_CACHE_KEY, payload);
        } catch (_) {}
    }
}

export function clearVideosCache() {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyVideoKeys(store);
            store.removeItem(VIDEOS_CACHE_KEY);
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
        const { collection, db, firebaseConfig, getDocs, query, where } = await import("../firebase-config.js");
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
            writeCache(items, firebaseConfig?.projectId);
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
