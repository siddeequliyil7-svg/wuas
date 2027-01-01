/**
 * WUAS — Shared Home Updates & Footer Social Links Store
 * Stored inside existing Firestore `settings` collection:
 * - `settings/home_updates`
 * - `settings/social_links`
 * Zero schema/rule changes required (public read, approved-admin write already enforced).
 */

import { MAX_MEDIA_DESC_LEN, MAX_MEDIA_TITLE_LEN, sanitizeHttpsUrl, stripHtmlAndControl } from "./media-utils.js";

import { getActiveCacheProjectId } from "./firestore-cache.js";

export const HOME_UPDATES_DOC_ID = "home_updates";
export const SOCIAL_LINKS_DOC_ID = "social_links";

const HOME_UPDATES_CACHE_KEY = "wuas:settings:home_updates:v2";
const SOCIAL_LINKS_CACHE_KEY = "wuas:settings:social_links:v2";
const LEGACY_SETTINGS_CACHE_KEYS = [
    "wuas:settings:home_updates:v1",
    "wuas:settings:social_links:v1"
];
const SETTINGS_CACHE_TTL_MS = 2 * 60 * 1000;

export const SOCIAL_PLATFORMS = [
    { key: "facebook", label: "Facebook", placeholder: "https://facebook.com/yourpage" },
    { key: "whatsapp", label: "WhatsApp", placeholder: "https://whatsapp.com/channel/... or +919876543210" },
    { key: "instagram", label: "Instagram", placeholder: "https://instagram.com/yourhandle" },
    { key: "youtube", label: "YouTube", placeholder: "https://youtube.com/@yourchannel" },
    { key: "telegram", label: "Telegram", placeholder: "https://t.me/yourchannel" }
];

export const UPDATE_TYPE_LABELS = {
    article: "Article",
    book: "Book",
    video: "Video",
    dars: "Dars",
    dars_category: "Dars",
    dars_class: "Dars",
    custom: "Update"
};

/**
 * Default social links state: every platform starts disabled and empty so icons stay hidden
 * until explicitly configured and turned on in Admin Panel -> Updates & Social.
 * Sample placeholder formats (commented out, not live links/numbers):
 *   facebook:  "https://facebook.com/yourpage"
 *   whatsapp:  "https://whatsapp.com/channel/..." or "+910000000000"
 *   instagram: "https://instagram.com/yourhandle"
 *   youtube:   "https://youtube.com/@yourchannel"
 *   telegram:  "https://t.me/yourchannel"
 */
export const DEFAULT_SOCIAL_LINKS_CONFIG = Object.freeze({
    facebook: Object.freeze({ rawInput: "", url: "", enabled: false }),
    whatsapp: Object.freeze({ rawInput: "", url: "", enabled: false }),
    instagram: Object.freeze({ rawInput: "", url: "", enabled: false }),
    youtube: Object.freeze({ rawInput: "", url: "", enabled: false }),
    telegram: Object.freeze({ rawInput: "", url: "", enabled: false })
});

/**
 * Safe, non-breaking demo fallback shown ONLY when BOTH admin updates and the
 * 5 latest published items fallback are empty (e.g., blank preview/testing environment).
 */
export const DEMO_UPDATE_ITEM = Object.freeze({
    id: "demo-preview-update",
    kind: "custom",
    sourceType: "custom",
    sourceId: "",
    sourceFolderId: "",
    title: "Welcome to WUAS Updates (Demo Preview)",
    text: "Sample preview item shown only when no admin updates or published items are available.",
    imageUrl: "",
    link: "",
    dateMs: 0,
    visible: true,
    isDemo: true
});

/**
 * Converts a WhatsApp phone number OR channel/group/wa.me HTTPS URL into a safe HTTPS URL.
 * Returns "" if invalid.
 */
export function normalizeWhatsAppLink(rawInput = "") {
    const raw = String(rawInput || "").trim();
    if (!raw) return "";

    // If it already looks like a URL, validate strictly as HTTPS
    if (/^https?:\/\//i.test(raw) || raw.includes(".com/") || raw.includes("wa.me/")) {
        const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        return sanitizeHttpsUrl(candidate);
    }

    // Otherwise treat as phone number: keep digits only (7–15 digits per E.164)
    const digitsOnly = raw.replace(/[^\d]/g, "");
    if (/^[0-9]{7,15}$/.test(digitsOnly)) {
        return `https://wa.me/${digitsOnly}`;
    }

    return "";
}

/**
 * Normalizes a social platform link (WhatsApp accepts phone numbers; others require HTTPS URL).
 */
export function normalizeSocialUrl(platformKey, rawInput = "") {
    const key = String(platformKey || "").trim().toLowerCase();
    const raw = String(rawInput || "").trim();
    if (!raw) return "";
    if (key === "whatsapp") {
        return normalizeWhatsAppLink(raw);
    }
    return sanitizeHttpsUrl(raw);
}

/**
 * Validates custom update link: allows safe https:// URL or relative site path (no javascript:/data:/http:).
 */
export function sanitizeUpdateLink(rawLink = "") {
    const raw = String(rawLink || "").trim();
    if (!raw) return "";
    if (/^https:\/\//i.test(raw)) return sanitizeHttpsUrl(raw);
    if (/^(\/(?!\/)|#|[a-z0-9_-]+\.html(?:[?#]|$))/i.test(raw)) {
        if (/[\s<>"'`\x00-\x1f\x7f]/.test(raw)) return "";
        return raw.slice(0, 500);
    }
    return "";
}

export function normalizeSocialLinksDoc(rawDoc = {}) {
    const out = {};
    for (const p of SOCIAL_PLATFORMS) {
        const entry = rawDoc && typeof rawDoc[p.key] === "object" ? rawDoc[p.key] : {};
        const rawUrl = String(entry?.rawInput ?? entry?.url ?? "").trim();
        const url = normalizeSocialUrl(p.key, rawUrl);
        out[p.key] = {
            rawInput: rawUrl.slice(0, 500),
            url,
            enabled: Boolean(entry?.enabled) && Boolean(url)
        };
    }
    return out;
}

export function parseUpdateTimestampMs(value) {
    if (!value) return 0;
    if (typeof value === "number" && Number.isFinite(value)) {
        return value > 1e12 ? value : value * 1000;
    }
    if (typeof value === "object") {
        if (typeof value.toMillis === "function") return Number(value.toMillis()) || 0;
        if (typeof value.seconds === "number") return value.seconds * 1000;
        if (typeof value._seconds === "number") return value._seconds * 1000;
    }
    const parsed = Date.parse(String(value));
    return Number.isFinite(parsed) ? parsed : 0;
}

export function formatUpdateDate(msOrVal) {
    const ms = parseUpdateTimestampMs(msOrVal);
    if (!ms) return "";
    try {
        return new Date(ms).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric"
        });
    } catch (_) {
        return "";
    }
}

export function normalizeHomeUpdateItem(rawItem, idx = 0) {
    if (!rawItem || typeof rawItem !== "object") return null;
    const id = stripHtmlAndControl(rawItem.id || `upd_${idx}_${Date.now().toString(36)}`, 80, "");
    const title = stripHtmlAndControl(rawItem.title || "", MAX_MEDIA_TITLE_LEN, "");
    if (!id || !title) return null;

    const kind = rawItem.kind === "existing" ? "existing" : "custom";
    const allowedSourceTypes = new Set(["article", "book", "video", "dars_category", "dars_class", "dars"]);
    const rawSourceType = String(rawItem.sourceType || "custom").toLowerCase();
    const sourceType = kind === "existing" && allowedSourceTypes.has(rawSourceType) ? rawSourceType : "custom";
    const sourceId = stripHtmlAndControl(rawItem.sourceId || "", 160, "");
    const sourceFolderId = stripHtmlAndControl(rawItem.sourceFolderId || "", 160, "");
    const rawImg = String(rawItem.imageUrl || "").trim();
    const imageUrl = rawImg && !/^data:/i.test(rawImg)
        ? (sanitizeHttpsUrl(rawImg) || (rawImg.startsWith("/") && !rawImg.startsWith("//") ? rawImg : ""))
        : "";
    const text = stripHtmlAndControl(rawItem.text || "", MAX_MEDIA_DESC_LEN, "");
    const link = sanitizeUpdateLink(rawItem.link || rawItem.url || "");
    const orderNum = Number(rawItem.order);
    const dateMs = parseUpdateTimestampMs(rawItem.dateMs || rawItem.date || rawItem.createdAt || 0);

    return {
        id,
        kind,
        sourceType,
        sourceId,
        sourceFolderId,
        title,
        text,
        imageUrl,
        link,
        dateMs,
        visible: rawItem.visible !== false,
        order: Number.isFinite(orderNum) ? orderNum : idx + 1
    };
}

export function normalizeHomeUpdatesDoc(rawDoc = {}) {
    const rawItems = Array.isArray(rawDoc?.items) ? rawDoc.items : [];
    const items = rawItems
        .map((it, idx) => normalizeHomeUpdateItem(it, idx))
        .filter(Boolean)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    return { items };
}

function purgeLegacySettingsKeys() {
    try {
        if (typeof sessionStorage === "undefined") return;
        LEGACY_SETTINGS_CACHE_KEYS.forEach((k) => {
            try { sessionStorage.removeItem(k); } catch (_) {}
        });
    } catch (_) {}
}

function readCache(key) {
    try {
        purgeLegacySettingsKeys();
        const activeProjectId = getActiveCacheProjectId();
        const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null;
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (activeProjectId && parsed?.projectId !== activeProjectId) {
            try { sessionStorage.removeItem(key); } catch (_) {}
            return null;
        }
        if (parsed && Date.now() - Number(parsed.savedAt || 0) < SETTINGS_CACHE_TTL_MS) {
            return parsed.data;
        }
    } catch (_) {}
    return null;
}

function writeCache(key, data, projectId = "") {
    try {
        purgeLegacySettingsKeys();
        const resolvedProjectId = String(projectId || getActiveCacheProjectId() || "").trim();
        if (typeof sessionStorage !== "undefined") {
            sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), projectId: resolvedProjectId, data }));
        }
    } catch (_) {}
}

export function clearHomeSettingsCache() {
    try {
        purgeLegacySettingsKeys();
        if (typeof sessionStorage !== "undefined") {
            sessionStorage.removeItem(HOME_UPDATES_CACHE_KEY);
            sessionStorage.removeItem(SOCIAL_LINKS_CACHE_KEY);
        }
    } catch (_) {}
}

export async function fetchHomeUpdatesSetting({ forceRefresh = false } = {}) {
    if (!forceRefresh) {
        const cached = readCache(HOME_UPDATES_CACHE_KEY);
        if (cached) return normalizeHomeUpdatesDoc(cached);
    }
    try {
        const { db, doc, firebaseConfig, getDoc } = await import("../firebase-config.js");
        const snap = await getDoc(doc(db, "settings", HOME_UPDATES_DOC_ID));
        const normalized = snap && snap.exists()
            ? normalizeHomeUpdatesDoc(snap.data())
            : { items: [] };
        writeCache(HOME_UPDATES_CACHE_KEY, normalized, firebaseConfig?.projectId);
        return normalized;
    } catch (_) {
        return { items: [] };
    }
}

export async function fetchSocialLinksSetting({ forceRefresh = false } = {}) {
    if (!forceRefresh) {
        const cached = readCache(SOCIAL_LINKS_CACHE_KEY);
        if (cached) return normalizeSocialLinksDoc(cached);
    }
    try {
        const { db, doc, firebaseConfig, getDoc } = await import("../firebase-config.js");
        const snap = await getDoc(doc(db, "settings", SOCIAL_LINKS_DOC_ID));
        const normalized = snap && snap.exists()
            ? normalizeSocialLinksDoc(snap.data())
            : normalizeSocialLinksDoc({});
        writeCache(SOCIAL_LINKS_CACHE_KEY, normalized, firebaseConfig?.projectId);
        return normalized;
    } catch (_) {
        return normalizeSocialLinksDoc({});
    }
}
