/**
 * WUAS — Shared Darses Data Layer (`dars_categories` & `dars_classes`)
 *
 * Collections:
 * - `dars_categories`: title, slug, description, coverUrl, accentColor, status ("draft"|"published"), order, classCount, createdAt, updatedAt
 * - `dars_classes`: categoryId, title, description, url, linkType ("youtube"|"telegram"|"link"), videoId, playlistId, status ("draft"|"published"), order, createdAt, updatedAt
 *
 * Public queries strictly filter `where("status", "==", "published")`
 * to satisfy Firestore security rules and keep drafts invisible to visitors.
 */

import { sanitizeColor, sanitizeImageUrl } from "../schema-validator.js";
import {
    MAX_MEDIA_DESC_LEN,
    MAX_MEDIA_TITLE_LEN,
    buildMediaSlug,
    detectMediaLinkType,
    isTelegramHttpsUrl,
    parseYouTubeUrl,
    sanitizeHttpsUrl,
    stripHtmlAndControl
} from "./media-utils.js";

import { getActiveCacheProjectId } from "./firestore-cache.js";

export const DARS_CATEGORIES_COLLECTION = "dars_categories";
export const DARS_CLASSES_COLLECTION = "dars_classes";

// Backwards-compatibility exports used by js/category-store.js & app.js
export const DARS_FOLDER_KIND = "dars_folder";
export const DARS_CLASS_TYPE = "DARS_CLASS";
export const DARS_FOLDER_PREFIX = "dars-";

const FOLDERS_CACHE_KEY = "wuas:dars:categories:v3";
const CLASSES_CACHE_KEY = "wuas:dars:classes:v3";
const LEGACY_DARS_CACHE_KEYS = [
    "wuas:dars:categories:v1",
    "wuas:dars:categories:v2",
    "wuas:dars:classes:v1",
    "wuas:dars:classes:v2"
];
const DARS_CACHE_TTL_MS = 3 * 60 * 1000;

export const DARS_ACCENT_PRESETS = [
    { label: "Deep Teal", hex: "#0B6E8A" },
    { label: "Sky Blue", hex: "#0284C7" },
    { label: "Royal Navy", hex: "#1E3A8A" },
    { label: "Emerald", hex: "#0F766E" },
    { label: "Slate", hex: "#334155" },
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
    const parsed = parseYouTubeUrl(rawUrl);
    return parsed.valid ? (parsed.videoId || "") : "";
}

export function isTelegramUrl(rawUrl) {
    return isTelegramHttpsUrl(rawUrl);
}

export function sanitizeDarsUrl(rawUrl) {
    return sanitizeHttpsUrl(rawUrl);
}

export function detectDarsLinkType(rawUrl) {
    return detectMediaLinkType(rawUrl) || "link";
}

export function getDarsExternalPlayUrl(item) {
    if (!item) return "";
    const raw = sanitizeHttpsUrl(item.url || "");
    if (!raw) return "";
    const yt = parseYouTubeUrl(raw);
    if (yt.valid) return yt.canonicalUrl;
    return raw;
}

export function buildDarsFolderSlug(title) {
    return buildMediaSlug(title, "dars");
}

export function buildDarsFolderId(title, existingIds = new Set()) {
    const slug = buildDarsFolderSlug(title).replace(/[^a-z0-9-]/g, "");
    const safeSlug = slug || `series-${Date.now().toString(36)}`;
    let candidate = `${DARS_FOLDER_PREFIX}${safeSlug}`.slice(0, 80);
    let counter = 2;
    while (existingIds.has(candidate)) {
        candidate = `${DARS_FOLDER_PREFIX}${safeSlug}-${counter}`.slice(0, 80);
        counter += 1;
    }
    return candidate;
}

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

export function normalizeDarsFolder(rawDoc, docId = "") {
    if (!rawDoc || typeof rawDoc !== "object") return null;
    const id = String(docId || rawDoc.id || "").trim();
    if (!id) return null;
    const title = stripHtmlAndControl(rawDoc.title || rawDoc.name || "", MAX_MEDIA_TITLE_LEN, "");
    if (!title) return null;
    const rawCover = String(rawDoc.coverUrl || "").trim();
    const coverCandidate = rawCover ? sanitizeHttpsUrl(sanitizeImageUrl(rawCover)) : "";
    const hasExplicitOrder = rawDoc.order !== undefined && rawDoc.order !== null && rawDoc.order !== "" && Number.isFinite(Number(rawDoc.order));
    const orderNum = hasExplicitOrder ? Number(rawDoc.order) : 0;
    const countNum = Number(rawDoc.classCount);
    const status = rawDoc.status === "draft" ? "draft" : "published";
    return {
        id,
        slug: stripHtmlAndControl(rawDoc.slug || buildDarsFolderSlug(title), 120, buildDarsFolderSlug(title)),
        title,
        description: stripHtmlAndControl(rawDoc.description || "", MAX_MEDIA_DESC_LEN, ""),
        coverUrl: coverCandidate && !/^data:/i.test(coverCandidate) ? coverCandidate : "",
        accentColor: sanitizeColor(rawDoc.accentColor || "", "#0B6E8A"),
        status,
        order: orderNum,
        sortOrderSet: hasExplicitOrder,
        classCount: Number.isFinite(countNum) && countNum >= 0 ? countNum : 0,
        updatedAt: rawDoc.updatedAt || null,
        createdAt: rawDoc.createdAt || null
    };
}

export function normalizeDarsClass(rawDoc, docId = "") {
    if (!rawDoc || typeof rawDoc !== "object") return null;
    const id = String(docId || rawDoc.id || "").trim();
    if (!id) return null;
    const title = stripHtmlAndControl(rawDoc.title || "", MAX_MEDIA_TITLE_LEN, "");
    const categoryId = String(rawDoc.categoryId || "").trim();
    const url = sanitizeHttpsUrl(rawDoc.url || "");
    if (!title || !categoryId || !url) return null;
    const yt = parseYouTubeUrl(url);
    const detected = detectMediaLinkType(url);
    const linkType = detected || (rawDoc.linkType === "youtube" || rawDoc.linkType === "telegram" ? rawDoc.linkType : "link");
    const hasExplicitOrder = rawDoc.order !== undefined && rawDoc.order !== null && rawDoc.order !== "" && Number.isFinite(Number(rawDoc.order));
    const orderNum = hasExplicitOrder ? Number(rawDoc.order) : 0;
    const status = rawDoc.status === "draft" ? "draft" : "published";
    return {
        id,
        categoryId,
        title,
        description: stripHtmlAndControl(rawDoc.description || "", MAX_MEDIA_DESC_LEN, ""),
        url,
        linkType,
        videoId: yt.valid ? (yt.videoId || "") : "",
        playlistId: yt.valid ? (yt.playlistId || "") : "",
        status,
        order: orderNum,
        sortOrderSet: hasExplicitOrder,
        updatedAt: rawDoc.updatedAt || null,
        createdAt: rawDoc.createdAt || null
    };
}

export function sortDarsFolders(folders = []) {
    return [...folders].sort((a, b) => {
        const aOrder = getEffectiveSortOrder(a);
        const bOrder = getEffectiveSortOrder(b);
        if (aOrder !== bOrder) return aOrder - bOrder;
        const aTime = toTimestampMs(a.createdAt);
        const bTime = toTimestampMs(b.createdAt);
        if (aTime !== bTime && aTime > 0 && bTime > 0) return aTime - bTime;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

export function sortDarsClasses(classes = []) {
    return [...classes].sort((a, b) => {
        const aOrder = getEffectiveSortOrder(a);
        const bOrder = getEffectiveSortOrder(b);
        if (aOrder !== bOrder) return aOrder - bOrder;
        const aTime = toTimestampMs(a.createdAt);
        const bTime = toTimestampMs(b.createdAt);
        if (aTime !== bTime && aTime > 0 && bTime > 0) return aTime - bTime;
        return String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" });
    });
}

function purgeLegacyDarsKeys(store) {
    if (!store || typeof store.removeItem !== "function") return;
    LEGACY_DARS_CACHE_KEYS.forEach((k) => {
        try { store.removeItem(k); } catch (_) {}
    });
}

function readCache(key, { allowExpired = false } = {}) {
    const activeProjectId = getActiveCacheProjectId();
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyDarsKeys(store);
            const raw = store.getItem(key);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.items)) continue;
            if (activeProjectId && parsed.projectId !== activeProjectId) {
                try { store.removeItem(key); } catch (_) {}
                continue;
            }
            if (!allowExpired && (!parsed.savedAt || Date.now() - Number(parsed.savedAt) >= DARS_CACHE_TTL_MS)) {
                continue;
            }
            return parsed;
        } catch (_) {}
    }
    return null;
}

function writeCache(key, items, projectId = "") {
    const resolvedProjectId = String(projectId || getActiveCacheProjectId() || "").trim();
    const payload = JSON.stringify({ savedAt: Date.now(), projectId: resolvedProjectId, items });
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyDarsKeys(store);
            store.setItem(key, payload);
        } catch (_) {}
    }
}

export function clearDarsCache() {
    for (const storeName of ["sessionStorage", "localStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            purgeLegacyDarsKeys(store);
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
    if (!includeHidden) {
        const cached = readCache(FOLDERS_CACHE_KEY);
        if (!forceRefresh && cached && Date.now() - cached.savedAt < DARS_CACHE_TTL_MS) {
            return cached.items.filter((f) => f.status === "published");
        }
        if (!forceRefresh && inFlightFolders) {
            const items = await inFlightFolders;
            return items.filter((f) => f.status === "published");
        }
    }

    const task = (async () => {
        const { collection, db, firebaseConfig, getDocs, query, where } = await import("../firebase-config.js");
        const colRef = collection(db, DARS_CATEGORIES_COLLECTION);
        const snapshot = includeHidden
            ? await getDocs(colRef)
            : await getDocs(query(colRef, where("status", "==", "published")));
        const folders = sortDarsFolders(
            snapshot.docs
                .map((docSnap) => normalizeDarsFolder(docSnap.data(), docSnap.id))
                .filter(Boolean)
        );
        if (!includeHidden) {
            writeCache(FOLDERS_CACHE_KEY, folders, firebaseConfig?.projectId);
        }
        return folders;
    })();

    if (!includeHidden && !forceRefresh) {
        inFlightFolders = task.finally(() => {
            if (inFlightFolders === task) inFlightFolders = null;
        });
    }

    try {
        const items = await (includeHidden || forceRefresh ? task : inFlightFolders);
        return includeHidden ? items : items.filter((f) => f.status === "published");
    } catch (error) {
        if (!includeHidden) {
            const cached = getCachedDarsFolders();
            if (cached.length) return cached.filter((f) => f.status === "published");
        }
        throw error;
    }
}

export async function fetchDarsClasses({ forceRefresh = false, includeHidden = false, categoryId = "" } = {}) {
    if (!includeHidden && !categoryId) {
        const cached = readCache(CLASSES_CACHE_KEY);
        if (!forceRefresh && cached && Date.now() - cached.savedAt < DARS_CACHE_TTL_MS) {
            return cached.items.filter((c) => c.status === "published");
        }
        if (!forceRefresh && inFlightClasses) {
            const items = await inFlightClasses;
            return items.filter((c) => c.status === "published");
        }
    }

    const task = (async () => {
        const { collection, db, firebaseConfig, getDocs, query, where } = await import("../firebase-config.js");
        const colRef = collection(db, DARS_CLASSES_COLLECTION);
        let q;
        if (includeHidden) {
            q = categoryId ? query(colRef, where("categoryId", "==", categoryId)) : colRef;
        } else {
            q = categoryId
                ? query(colRef, where("status", "==", "published"), where("categoryId", "==", categoryId))
                : query(colRef, where("status", "==", "published"));
        }
        const snapshot = await getDocs(q);
        const classes = sortDarsClasses(
            snapshot.docs
                .map((docSnap) => normalizeDarsClass(docSnap.data(), docSnap.id))
                .filter(Boolean)
        );
        if (!includeHidden && !categoryId) {
            writeCache(CLASSES_CACHE_KEY, classes, firebaseConfig?.projectId);
        }
        return classes;
    })();

    if (!includeHidden && !categoryId && !forceRefresh) {
        inFlightClasses = task.finally(() => {
            if (inFlightClasses === task) inFlightClasses = null;
        });
    }

    try {
        const items = await (includeHidden || categoryId || forceRefresh ? task : inFlightClasses);
        return includeHidden ? items : items.filter((c) => c.status === "published");
    } catch (error) {
        if (!includeHidden && !categoryId) {
            const cached = getCachedDarsClasses();
            if (cached.length) return cached.filter((c) => c.status === "published");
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
