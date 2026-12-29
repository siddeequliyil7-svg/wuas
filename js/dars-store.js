/**
 * WUAS — Shared Darses Data Layer (Folders & Classes)
 *
 * Uses existing Firestore rules-allowed collections WITHOUT modifying firestore.rules:
 * - Dars Categories (Folders): stored in `categories` with `kind: "dars_folder"`, `isDarsFolder: true`,
 *   and doc ID prefixed `dars-` (filtered out of regular article categories in category-store.js).
 * - Dars Classes: stored in `articles` with `type: "DARS_CLASS"`, `isDarsClass: true`,
 *   `category: "DARS"`, `categoryId: <folderId>`, and `status: "published"` (filtered out of
 *   regular Articles, Books, Videos, and Home banners).
 */

import { sanitizeColor, sanitizeImageUrl, sanitizeString, slugifyText } from "../schema-validator.js";

export const DARS_FOLDER_KIND = "dars_folder";
export const DARS_CLASS_TYPE = "DARS_CLASS";
export const DARS_FOLDER_PREFIX = "dars-";

const FOLDERS_CACHE_KEY = "wuas:dars:folders:v1";
const CLASSES_CACHE_KEY = "wuas:dars:classes:v1";
const DARS_CACHE_TTL_MS = 5 * 60 * 1000;

export const DARS_ACCENT_PRESETS = [
    { label: "Sky Blue", hex: "#0284C7" },
    { label: "Deep Teal", hex: "#0B6E8A" },
    { label: "Royal Navy", hex: "#1E3A8A" },
    { label: "Emerald", hex: "#0F766E" },
    { label: "Indigo", hex: "#4338CA" },
    { label: "Amber", hex: "#B45309" }
];

let inFlightFolders = null;
let inFlightClasses = null;

export function isDarsFolderDoc(data, docId = "") {
    if (!data || typeof data !== "object") return false;
    const id = String(docId || data.id || "").trim().toLowerCase();
    return data.kind === DARS_FOLDER_KIND ||
        data.isDarsFolder === true ||
        id.startsWith(DARS_FOLDER_PREFIX);
}

export function isDarsClassDoc(data) {
    if (!data || typeof data !== "object") return false;
    const type = String(data.type || "").trim().toUpperCase();
    return data.isDarsClass === true || type === DARS_CLASS_TYPE;
}

export function extractYouTubeVideoId(rawUrl) {
    const str = String(rawUrl || "").trim();
    if (!str) return "";
    const match = str.match(
        /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i
    );
    return match ? match[1] : "";
}

export function isTelegramUrl(rawUrl) {
    const str = String(rawUrl || "").trim();
    if (!str) return false;
    return /^(?:https?:\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\/|tg:\/\/)/i.test(str);
}

export function sanitizeDarsUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    if (/^tg:\/\/[a-z0-9_\-.]+/i.test(trimmed) && !/[<>"'\s]/.test(trimmed)) {
        return trimmed;
    }
    if (/^https?:\/\//i.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            if (parsed.hostname && !parsed.username && !parsed.password) {
                return parsed.href;
            }
        } catch (_) {
            return "";
        }
    }
    return "";
}

export function detectDarsLinkType(rawUrl, preferredType = "auto") {
    const pref = String(preferredType || "auto").trim().toLowerCase();
    if (pref === "youtube" || pref === "telegram") return pref;
    if (extractYouTubeVideoId(rawUrl)) return "youtube";
    if (isTelegramUrl(rawUrl)) return "telegram";
    return "link";
}

export function getDarsExternalPlayUrl(item) {
    if (!item) return "";
    const raw = sanitizeDarsUrl(item.url || item.videoUrl || item.youtubeUrl || item.telegramUrl || item.externalUrl || "");
    if (item.linkType === "youtube" || extractYouTubeVideoId(raw)) {
        const ytId = extractYouTubeVideoId(raw);
        if (ytId) return `https://www.youtube.com/watch?v=${ytId}`;
    }
    return raw;
}

export function buildDarsFolderSlug(title) {
    const base = slugifyText(String(title || "").trim())
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return base ? base.slice(0, 64) : `series-${Date.now().toString(36)}`;
}

export function buildDarsFolderId(title, existingIds = new Set()) {
    const slug = buildDarsFolderSlug(title);
    let candidate = `${DARS_FOLDER_PREFIX}${slug}`;
    let counter = 2;
    while (existingIds.has(candidate)) {
        candidate = `${DARS_FOLDER_PREFIX}${slug}-${counter}`;
        counter += 1;
    }
    return candidate;
}

export function normalizeDarsFolder(rawDoc, docId = "") {
    if (!rawDoc || typeof rawDoc !== "object") return null;
    const id = String(docId || rawDoc.id || "").trim();
    if (!id || !isDarsFolderDoc(rawDoc, id)) return null;
    const title = sanitizeString(rawDoc.title || rawDoc.name || "", 120, "");
    if (!title) return null;
    const rawCover = rawDoc.coverUrl || rawDoc.imageUrl || "";
    const coverUrl = rawCover ? sanitizeImageUrl(String(rawCover)) : "";
    const orderNum = Number(rawDoc.order);
    return {
        id,
        slug: sanitizeString(rawDoc.slug || id.replace(/^dars-/, ""), 100, ""),
        title,
        name: title,
        description: sanitizeString(rawDoc.description || "", 320, ""),
        speaker: sanitizeString(rawDoc.speaker || rawDoc.ustad || "", 120, ""),
        coverUrl: coverUrl && !/^data:/i.test(coverUrl) ? coverUrl : "",
        accentColor: sanitizeColor(rawDoc.accentColor || "", "#0284C7"),
        order: Number.isFinite(orderNum) ? orderNum : 10,
        visible: rawDoc.visible !== false,
        kind: DARS_FOLDER_KIND,
        isDarsFolder: true,
        updatedAt: rawDoc.updatedAt || null,
        createdAt: rawDoc.createdAt || null
    };
}

export function normalizeDarsClass(rawDoc, docId = "") {
    if (!rawDoc || typeof rawDoc !== "object") return null;
    const id = String(docId || rawDoc.id || "").trim();
    if (!id || !isDarsClassDoc(rawDoc)) return null;
    const title = sanitizeString(rawDoc.title || "", 200, "");
    const categoryId = sanitizeString(rawDoc.categoryId || rawDoc.folderId || "", 120, "");
    if (!title || !categoryId) return null;
    const url = sanitizeDarsUrl(
        rawDoc.url || rawDoc.videoUrl || rawDoc.youtubeUrl || rawDoc.telegramUrl || rawDoc.externalUrl || ""
    );
    const linkType = detectDarsLinkType(url, rawDoc.linkType || "auto");
    const ytId = linkType === "youtube" || extractYouTubeVideoId(url) ? extractYouTubeVideoId(url) : "";
    const orderNum = Number(rawDoc.order);
    return {
        id,
        categoryId,
        folderId: categoryId,
        title,
        order: Number.isFinite(orderNum) ? orderNum : 1,
        linkType: ytId ? "youtube" : (isTelegramUrl(url) ? "telegram" : linkType),
        url,
        videoUrl: ytId ? url : "",
        youtubeUrl: ytId ? url : "",
        telegramUrl: isTelegramUrl(url) || linkType === "telegram" ? url : "",
        youtubeId: ytId,
        speaker: sanitizeString(rawDoc.speaker || "", 120, ""),
        note: sanitizeString(rawDoc.note || rawDoc.duration || "", 140, ""),
        status: sanitizeString(rawDoc.status || "published", 32, "published"),
        visible: rawDoc.visible !== false,
        type: DARS_CLASS_TYPE,
        isDarsClass: true,
        updatedAt: rawDoc.updatedAt || null,
        createdAt: rawDoc.createdAt || null
    };
}

export function sortDarsFolders(folders = []) {
    return [...folders].sort((a, b) => {
        const orderDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
        if (orderDiff !== 0) return orderDiff;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

export function sortDarsClasses(classes = []) {
    return [...classes].sort((a, b) => {
        const orderDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
        if (orderDiff !== 0) return orderDiff;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

function readCache(key) {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            const raw = store.getItem(key);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.items)) {
                return parsed;
            }
        } catch (_) {}
    }
    return null;
}

function writeCache(key, items) {
    const payload = JSON.stringify({ savedAt: Date.now(), items });
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (store) store.setItem(key, payload);
        } catch (_) {}
    }
}

export function clearDarsCache() {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            store.removeItem(FOLDERS_CACHE_KEY);
            store.removeItem(CLASSES_CACHE_KEY);
        } catch (_) {}
    }
}

export function getCachedDarsFolders() {
    return readCache(FOLDERS_CACHE_KEY)?.items || [];
}

export function getCachedDarsClasses() {
    return readCache(CLASSES_CACHE_KEY)?.items || [];
}

export async function fetchDarsFolders({ forceRefresh = false, includeHidden = false } = {}) {
    const cached = readCache(FOLDERS_CACHE_KEY);
    if (!forceRefresh && cached && Date.now() - cached.savedAt < DARS_CACHE_TTL_MS) {
        return includeHidden ? cached.items : cached.items.filter(f => f.visible !== false);
    }
    if (!forceRefresh && inFlightFolders) {
        const items = await inFlightFolders;
        return includeHidden ? items : items.filter(f => f.visible !== false);
    }

    const task = (async () => {
        const { collection, db, getDocs } = await import("../firebase-config.js");
        const snapshot = await getDocs(collection(db, "categories"));
        const folders = sortDarsFolders(
            snapshot.docs
                .map(docSnap => normalizeDarsFolder(docSnap.data(), docSnap.id))
                .filter(Boolean)
        );
        writeCache(FOLDERS_CACHE_KEY, folders);
        return folders;
    })();

    if (!forceRefresh) {
        inFlightFolders = task.finally(() => {
            if (inFlightFolders === task) inFlightFolders = null;
        });
    }

    try {
        const items = await (forceRefresh ? task : inFlightFolders);
        return includeHidden ? items : items.filter(f => f.visible !== false);
    } catch (error) {
        if (cached?.items?.length) {
            return includeHidden ? cached.items : cached.items.filter(f => f.visible !== false);
        }
        throw error;
    }
}

export async function fetchDarsClasses({ forceRefresh = false, includeHidden = false } = {}) {
    const cached = readCache(CLASSES_CACHE_KEY);
    if (!forceRefresh && cached && Date.now() - cached.savedAt < DARS_CACHE_TTL_MS) {
        return includeHidden ? cached.items : cached.items.filter(c => c.visible !== false && c.status !== "draft");
    }
    if (!forceRefresh && inFlightClasses) {
        const items = await inFlightClasses;
        return includeHidden ? items : items.filter(c => c.visible !== false && c.status !== "draft");
    }

    const task = (async () => {
        const { collection, db, getDocs, query, where } = await import("../firebase-config.js");
        const q = query(collection(db, "articles"), where("type", "==", DARS_CLASS_TYPE));
        let snapshot;
        try {
            snapshot = await getDocs(q);
        } catch (queryErr) {
            // Safe fallback if a composite/query constraint fails on cached or older environments
            snapshot = await getDocs(collection(db, "articles"));
        }
        const classes = sortDarsClasses(
            snapshot.docs
                .map(docSnap => normalizeDarsClass(docSnap.data(), docSnap.id))
                .filter(Boolean)
        );
        writeCache(CLASSES_CACHE_KEY, classes);
        return classes;
    })();

    if (!forceRefresh) {
        inFlightClasses = task.finally(() => {
            if (inFlightClasses === task) inFlightClasses = null;
        });
    }

    try {
        const items = await (forceRefresh ? task : inFlightClasses);
        return includeHidden ? items : items.filter(c => c.visible !== false && c.status !== "draft");
    } catch (error) {
        if (cached?.items?.length) {
            return includeHidden ? cached.items : cached.items.filter(c => c.visible !== false && c.status !== "draft");
        }
        throw error;
    }
}

export async function fetchDarsData({ forceRefresh = false, includeHidden = false } = {}) {
    const [foldersRes, classesRes] = await Promise.allSettled([
        fetchDarsFolders({ forceRefresh, includeHidden }),
        fetchDarsClasses({ forceRefresh, includeHidden })
    ]);
    return {
        folders: foldersRes.status === "fulfilled" ? foldersRes.value : getCachedDarsFolders(),
        classes: classesRes.status === "fulfilled" ? classesRes.value : getCachedDarsClasses(),
        error: foldersRes.status === "rejected" ? foldersRes.reason : (classesRes.status === "rejected" ? classesRes.reason : null)
    };
}
