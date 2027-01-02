import { safeInit, runWithErrorBoundary } from "./js/ui-safe.js";
import { FALLBACK_ARTICLES, FALLBACK_ARTICLE_ITEMS, FALLBACK_BOOKS } from './fallback-data.js';
export { FALLBACK_ARTICLES, FALLBACK_BOOKS };
/**
 * NUQTHA — Frosted Glass Feed Engine
 * Realtime Firestore → Category-Sectioned Feed, Latest-First
 * Protected by Strict Schema Validator & Safe Fallbacks
 */
import { db, doc, getDoc } from "./firebase-config.js";
import { appendImageVersionParam, normalizeArticleDoc, parseTimestampMillis, getStoryUrl, getArticleImageUrl, getHomeCardImageUrl, sanitizeCategory } from "./schema-validator.js";
import { fetchArticleSearchContent, fetchPublicCollections, getDeferredImageAttributes, installLazyFirestoreImages, scanImages, stripListHeavyFields, waitForContainerImages } from "./js/public-image-loader.js";
import { canViewerAccessRecord, filterPublicCollections, getStatusMeta, isExcludedPublicRecord, isPubliclyPublished } from "./js/public-status.js";
import { ADMIN_SESSION_KEY, getCachedAuthUser, getCurrentAuthSession, waitForInitialAuthState } from "./js/auth-system.js";
import { syncReadingBg } from "./reading-theme.js";
import { getBookChapterIds } from "./book-data.js";
import { getSiteOrigin, getAbsoluteUrl, updatePageMeta, PRIMARY_DOMAIN } from "./site-config.js";
import { areSameBookByTitle, countBookChapters, filterAndSortChapters, prefetchBookPage, saveBookChapterListCache } from "./js/book-data.js";
import { PRIMARY_AUTHORS, cleanMalayalamText, getAuthorsMap, getAuthorPhoto, slugifyAuthor } from "./js/author-service.js";
import { categoryUrl, categoryTag, normalizeCategoryName, categorySlug, handleCategoryLinkClick } from "./js/category-link.js";
import { getArticleCategoryId, getCachedCategories, getCategories, mergeCategoryOptions, slugifyCategory } from "./js/category-store.js";
import {
    HOME_WARM_STORAGE_KEY,
    PUBLIC_COLLECTIONS_CACHE_KEY,
    checkIsRateLimited,
    indexArticleSlugs,
    readArticlesListCache,
    readTtlCache,
    writeArticlesListCache
} from "./js/firestore-cache.js";
import {
    extractYouTubeVideoId as extractDarsYouTubeId,
    fetchDarsData,
    getCachedDarsClasses,
    getCachedDarsFolders,
    getDarsExternalPlayUrl,
    isDarsClassDoc,
    isTelegramUrl,
    sortDarsClasses,
    sortDarsFolders
} from "./js/dars-store.js";
import { fetchVideos, getCachedVideos, sortVideoItems } from "./js/videos-store.js";
import { openYouTubePlayerSheet } from "./js/player-sheet.js";
import { parseYouTubeUrl, sanitizeHttpsUrl } from "./js/media-utils.js";
import { trackMediaOpen } from "./js/analytics-tracker.js";
import {
    fetchHomeUpdatesSetting,
    fetchSocialLinksSetting,
    formatUpdateDate,
    parseUpdateTimestampMs,
    sanitizeUpdateLink,
    SOCIAL_PLATFORMS,
    UPDATE_TYPE_LABELS
} from "./js/home-settings-store.js";

let deferredBootScheduled = false;
function scheduleDeferredBootModules() {
    if (deferredBootScheduled || typeof window === "undefined") return;
    deferredBootScheduled = true;
    const runDeferred = () => {
        import("./js/auth-ui.js")
            .then(({ initHeaderAuthUI }) => initHeaderAuthUI())
            .catch(() => {});
        import("./src/install.js")
            .then(({ initInstall, registerServiceWorker, syncInstallItems }) => {
                registerServiceWorker();
                initInstall();
                syncInstallItems();
            })
            .catch(() => {});
        import("./src/app-experience.js")
            .then(({ initAppExperience, requestNotificationPermission }) => {
                initAppExperience();
                if (typeof window.Notification !== "undefined") {
                    window.requestNUQTHANotifications = requestNotificationPermission;
                }
            })
            .catch(() => {});
    };
    if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => setTimeout(runDeferred, 0));
    } else {
        setTimeout(runDeferred, 0);
    }
}

void syncReadingBg();

/* ═══════════ Pre-bundled Fallback Data for 100% Uptime & Smooth Load ═══════════ */
const CACHE_KEY = 'nuqtha_cached_articles_v18';
let appDataPromise;
let appDataPromiseSettled = false;
let currentAuthSession = { user: null, isAdmin: false, idToken: "" };
let authRefreshListenerBound = false;
let lastRenderedFeedSignature = "";
let bannerAutoPlayTimer = null;
let wuasHeroAutoTimer = null;

function buildAdminStatusBadgeHtml(record) {
    if (!currentAuthSession?.isAdmin || !record || isPubliclyPublished(record)) return "";
    const meta = getStatusMeta(record);
    const isAdminsOnly = meta.status === "admins_only";
    const badgeClass = isAdminsOnly ? "admin-status-badge--admins" : "admin-status-badge--draft";
    const label = isAdminsOnly ? "Admins Only" : "Draft";
    return `<span class="admin-status-badge ${badgeClass}" translate="no">${escapeHtml(label)}</span>`;
}
const VIDEOS_PAGE_SIZE = 12;
const DARS_CLASSES_PAGE_SIZE = 24;
const ARTICLES_PAGE_SIZE = 20;
const SAVED_ARTICLES_KEY = "nuqtha_saved_books";
let videosState = {
    items: getCachedVideos(),
    loaded: false,
    loading: false,
    error: null,
    activeChip: "__ALL__",
    visibleCount: VIDEOS_PAGE_SIZE
};
let booksUiState = {
    activeChip: "__ALL__"
};
let articlesUiState = {
    search: "",
    activeChip: "__ALL__",
    visibleCount: ARTICLES_PAGE_SIZE,
    expandedTopics: new Set()
};
let darsState = {
    folders: getCachedDarsFolders(),
    classes: getCachedDarsClasses(),
    loaded: false,
    loading: false,
    error: null,
    search: "",
    activeChip: "__ALL__",
    classSearch: "",
    visibleClassCount: DARS_CLASSES_PAGE_SIZE
};
let selectedDarsFolderId = "";
let homeUpdatesRequestId = 0;
const SOCIAL_ICON_SVGS = {
    facebook: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.6V4.4c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1v2.1H7.7v3h2.5V21h3.3z"/></svg>`,
    whatsapp: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.04 2a9.9 9.9 0 0 0-8.44 15.05L2.5 21.5l4.6-1.2A9.9 9.9 0 1 0 12.04 2Zm5.8 14.02c-.24.67-1.4 1.29-1.93 1.35-.5.06-1.12.09-1.81-.11-.42-.13-.96-.31-1.65-.61-2.9-1.25-4.79-4.18-4.94-4.38-.15-.2-1.18-1.57-1.18-3s.75-2.13 1.02-2.42c.27-.29.59-.36.79-.36h.57c.18 0 .43-.07.67.51.25.59.84 2.04.91 2.19.07.15.12.32.02.52-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.76 1.25 1.63 2.03 1.12 1 2.07 1.31 2.36 1.46.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.2-.29.39-.24.66-.14.27.1 1.7.8 1.99.95.29.15.49.22.56.34.07.12.07.7-.17 1.37Z"/></svg>`,
    instagram: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>`,
    youtube: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.6 7.2a2.7 2.7 0 0 0-1.9-1.9C18 4.8 12 4.8 12 4.8s-6 0-7.7.5a2.7 2.7 0 0 0-1.9 1.9A28.4 28.4 0 0 0 2 12a28.4 28.4 0 0 0 .4 4.8 2.7 2.7 0 0 0 1.9 1.9c1.7.5 7.7.5 7.7.5s6 0 7.7-.5a2.7 2.7 0 0 0 1.9-1.9A28.4 28.4 0 0 0 22 12a28.4 28.4 0 0 0-.4-4.8ZM10 15V9l5.2 3L10 15Z"/></svg>`,
    telegram: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.66 4.44 3.47 11.08c-1.17.47-1.16 1.13-.21 1.42l4.41 1.38 10.22-6.44c.48-.29.92-.13.56.19l-8.28 7.47-.31 4.61c.45 0 .65-.21.9-.45l2.17-2.11 4.51 3.33c.83.46 1.43.22 1.64-.77l2.96-13.95c.3-1.22-.46-1.77-1.38-1.32Z"/></svg>`
};
const UPDATE_FALLBACK_ICON_SVGS = {
    article: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v18H6.5A2.5 2.5 0 0 1 4 18.5v-13Z"/><path d="M8 8h7M8 12h7M8 16h4"/></svg>`,
    book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></svg>`,
    video: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4.5" width="19" height="15" rx="3.5"/><path d="m10 9.5 5 2.5-5 2.5v-5Z" fill="currentColor" stroke="none"/></svg>`,
    dars: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 10 12 5 2 10l10 5 10-5Z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>`,
    custom: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`
};
export const DEFAULT_FRONT_MORE_MENU = [
    { id: "menu-authors", label: "AUTHORS (എഴുത്തുകാർ)", url: "author.html?id=സയ്യിദ്-സൽമാൻ-അദനി-കരിപ്പൂർ", icon: "✍️", order: 1, targetBlank: false, isActive: true },
    { id: "menu-contact", label: "ABOUT & CONTACT", url: "contact.html", icon: "📬", order: 2, targetBlank: false, isActive: true }
];
const SYNTHETIC_FALLBACK_APP_IDS = new Set([
    "history-article-2",
    "islamic-scholar-1", "islamic-scholar-2", "islamic-scholar-3", "islamic-scholar-4",
    "kerala-scholar-1", "kerala-scholar-2", "kerala-scholar-3", "kerala-scholar-4",
    "story-baghdad-wisdom", "story-cordoba-lantern", "story-compassion-medina",
    "history-andalus-libraries", "history-hudaybiyyah-diplomacy",
    "study-quran-reflection", "study-fiqh-methodology"
]);

installLazyFirestoreImages();

function preloadLcpImage(rawUrl) {
    if (!rawUrl || typeof document === "undefined" || !document.head) return;
    if (/^data:|^blob:/i.test(rawUrl) || /(?:^|\/)(?:cover|article)-placeholder\.svg(?:[?#].*)?$/i.test(rawUrl)) return;
    try {
        const existing = document.head.querySelector('link[data-nuqtha-lcp-preload="true"]');
        if (existing) {
            if (existing.getAttribute("href") === rawUrl) return;
            existing.setAttribute("href", rawUrl);
            return;
        }
        const link = document.createElement("link");
        link.rel = "preload";
        link.as = "image";
        link.href = rawUrl;
        link.setAttribute("fetchpriority", "high");
        link.setAttribute("data-nuqtha-lcp-preload", "true");
        document.head.appendChild(link);
    } catch (_) {}
}

function buildCardImageMarkup(item, className, alt, width, height, eager = false, fallbackUrl = "") {
    const isBook = isBookEntity(item);
    const rawUrl = width <= 600 ? getHomeCardImageUrl(item, "") : getArticleImageUrl(item, "");
    const versionSeed = item?.updatedAt || item?.publishedAt || item?.createdAt || "";
    const versionedRawUrl = rawUrl ? appendImageVersionParam(rawUrl, versionSeed) : "";
    const deferredAttributes = getDeferredImageAttributes(item);
    const safeFallback = isBook
        ? (fallbackUrl || "/cover-placeholder.svg")
        : (/(?:^|\/)(?:cover|article)-placeholder\.svg(?:[?#].*)?$/i.test(String(fallbackUrl || "")) ? "" : fallbackUrl);
    const imageUrl = versionedRawUrl || (deferredAttributes ? "" : safeFallback);
    if (!imageUrl && !deferredAttributes) return "";

    const isHighLcp = eager === true;
    const isEager = isHighLcp || eager === "eager";
    const sourceAttribute = imageUrl ? `src="${escapeHtml(imageUrl)}"` : "";
    const styleAttribute = (isEager && imageUrl)
        ? `style="position:absolute;inset:0;opacity:1;z-index:2;"`
        : `style="position:absolute;inset:0;opacity:0;transition:opacity .22s ease;"`;
    const priority = isHighLcp
        ? 'loading="eager" fetchpriority="high"'
        : (isEager ? 'loading="eager"' : 'loading="lazy" fetchpriority="low"');
    const entityAttribute = `data-nuqtha-entity="${isBook ? "book" : "article"}"`;
    return `<img ${sourceAttribute} ${deferredAttributes} ${entityAttribute} alt="${escapeHtml(alt)}" class="${className}" width="${width}" height="${height}" ${priority} decoding="async" ${styleAttribute} data-nuqtha-cover="true">`;
}

function hasImmediateCardImage(item) {
    return Boolean(getArticleImageUrl(item, "") || getHomeCardImageUrl(item, ""));
}

function hasPendingOrImmediateCardImage(item) {
    return Boolean(hasImmediateCardImage(item) || getDeferredImageAttributes(item));
}

function hasBookCoverSource(book) {
    return Boolean(getArticleImageUrl(book, "") || getDeferredImageAttributes(book));
}

function safeCacheArticles(articles, meta = null) {
    if (!Array.isArray(articles) || articles.length === 0) return;
    try {
        const inlineLimit = 185 * 1024;
        const lightweight = articles.map(a => {
            const imageUrl = getArticleImageUrl(a, "");
            const thumbnailUrl = getArticleImageUrl({
                imageUrl: a.thumbnailUrl,
                coverUrl: a.thumbnail,
                thumbUrl: a.thumbUrl,
                thumb: a.thumb,
                coverImage: a.ogImage
            }, "") || imageUrl;
            const itemLimit = isBookEntity(a) ? 350 * 1024 : inlineLimit;
            const copy = stripListHeavyFields(a, itemLimit);
            delete copy.content;
            delete copy.transcription;
            const keptImageUrl = imageUrl && (!/^data:image\//i.test(imageUrl) || imageUrl.length <= itemLimit);
            const strippedCover = Boolean(imageUrl && !keptImageUrl);
            if (keptImageUrl) {
                copy.imageUrl = imageUrl;
            }
            if (thumbnailUrl && (!/^data:image\//i.test(thumbnailUrl) || thumbnailUrl.length <= itemLimit)) {
                copy.thumbnailUrl = thumbnailUrl;
                copy.thumbUrl = thumbnailUrl;
            }
            copy._hasAnyImageField = Boolean(imageUrl || a._hasAnyImageField);
            copy._hasDeferredImage = Boolean(strippedCover || (!keptImageUrl && a._hasDeferredImage));
            if (a._imageCollection) copy._imageCollection = a._imageCollection;
            if (a._imageDocId) copy._imageDocId = a._imageDocId;
            if (a._imageFallbackCollection) copy._imageFallbackCollection = a._imageFallbackCollection;
            if (a._imageFallbackDocId) copy._imageFallbackDocId = a._imageFallbackDocId;
            if (Array.isArray(a._imageFallbacks) && a._imageFallbacks.length) copy._imageFallbacks = a._imageFallbacks;
            return copy;
        });
        writeArticlesListCache(lightweight, meta);
    } catch (e) {
        try {
            if (typeof window.clearVolatileStorage === "function") {
                window.clearVolatileStorage(sessionStorage);
            }
        } catch (_) {}
    }
}

let allArticles = [];
let hasFirestoreContent = false;
let hasPersistedRealCache = false;
try {
    // Purge outdated or corrupted cache keys
    sessionStorage.removeItem('nuqtha_cached_articles');
    localStorage.removeItem('nuqtha_cached_articles');
    sessionStorage.removeItem('nuqtha_cached_articles_v5');
    localStorage.removeItem('nuqtha_cached_articles_v5');
    sessionStorage.removeItem('nuqtha_cached_articles_v10');
    localStorage.removeItem('nuqtha_cached_articles_v10');
    sessionStorage.removeItem('nuqtha_cached_articles_v13');
    sessionStorage.removeItem('nuqtha_cached_articles_v14');
    sessionStorage.removeItem('nuqtha_cached_articles_v16');
    localStorage.removeItem('nuqtha_cached_articles_v16');
    sessionStorage.removeItem('nuqtha_cached_articles_v17');
    localStorage.removeItem('nuqtha_cached_articles_v17');

    const cachedHit = readArticlesListCache({
        allowExpired: true,
        validate: parsed => {
            const hasNoAiStudio = !parsed.some(a =>
                (a.imageUrl || "").includes("aistudio") ||
                (a.thumbnailUrl || "").includes("aistudio") ||
                (a.imageUrl || "").includes("og-cover.png") ||
                (a.thumbnailUrl || "").includes("og-cover.png")
            );
            const hasNoOldAuthor = !parsed.some(a => (a.author || "").includes("അബൂബക്കർ"));
            return hasNoAiStudio && hasNoOldAuthor;
        }
    });
    if (cachedHit && Array.isArray(cachedHit.data) && cachedHit.data.length > 0) {
        const cleanedCached = cachedHit.data.filter(a =>
            isPubliclyPublished(a) && !isDeletedArticleRecord(a) && !isExcludedDummyBookRecord(a) && !isExcludedPublicRecord(a)
        );
        const cacheIsSynthetic = isSyntheticFallbackAppSet(cleanedCached.filter(a => !isBookEntity(a)));
        if (!cacheIsSynthetic && cleanedCached.length > 0) {
            allArticles = cleanedCached;
            hasPersistedRealCache = true;
            indexArticleSlugs(allArticles);
        }
    }

    if (!hasPersistedRealCache) {
        const collectionsHit = readTtlCache(PUBLIC_COLLECTIONS_CACHE_KEY, 24 * 60 * 60 * 1000, {
            allowExpired: true
        });
        const colData = collectionsHit?.data;
        if (colData && (Array.isArray(colData.articles) || Array.isArray(colData.books))) {
            const mergedCached = [
                ...(Array.isArray(colData.articles) ? colData.articles : []),
                ...(Array.isArray(colData.books) ? colData.books : [])
            ]
                .filter(a => a && !a._isFallback && isPubliclyPublished(a) && !isDeletedArticleRecord(a) && !isExcludedDummyBookRecord(a) && !isExcludedPublicRecord(a))
                .map(a => normalizeArticleDoc(a, a.id));
            if (mergedCached.length > 0 && !isSyntheticFallbackAppSet(mergedCached.filter(a => !isBookEntity(a)))) {
                allArticles = mergedCached;
                hasPersistedRealCache = true;
                indexArticleSlugs(allArticles);
            }
        }
    }

    if (hasPersistedRealCache) {
        try { localStorage.setItem(HOME_WARM_STORAGE_KEY, "1"); } catch (_) {}
        try { sessionStorage.setItem("nuqtha_initial_loaded", "1"); } catch (_) {}
    }
} catch (e) {}

// Do not pre-fill with hardcoded old articles from previous Firebase projects.
if (!Array.isArray(allArticles)) {
    allArticles = [];
}

let siteAuthorsMap = null;
try {
    for (const store of [sessionStorage, localStorage]) {
        const stored = store?.getItem('nuqtha_cached_authors');
        if (stored) {
            const parsed = JSON.parse(stored);
            const resolvedMap = (parsed && typeof parsed === "object" && parsed.data && typeof parsed.savedAt === "number")
                ? parsed.data
                : parsed;
            if (resolvedMap && typeof resolvedMap === "object" && Object.keys(resolvedMap).length > 0) {
                siteAuthorsMap = resolvedMap;
                break;
            }
        }
    }
} catch (e) {}

if (!siteAuthorsMap) {
    siteAuthorsMap = {};
    PRIMARY_AUTHORS.forEach(p => {
        siteAuthorsMap[p.slug] = { ...p };
        siteAuthorsMap[cleanMalayalamText(p.name)] = { ...p };
        siteAuthorsMap[slugifyAuthor(p.name)] = { ...p };
    });
    const salman = PRIMARY_AUTHORS[0];
    siteAuthorsMap["സയ്യിദ് സൽമാൻ"] = salman;
    siteAuthorsMap["സയ്യിദ്-സൽമാൻ"] = salman;
    siteAuthorsMap["sayyid-salman"] = salman;
    siteAuthorsMap["sayyid salman"] = salman;
    siteAuthorsMap[cleanMalayalamText("സയ്യിദ് സൽമാൻ")] = salman;

    const sulaaiman = PRIMARY_AUTHORS[1];
    siteAuthorsMap["സുലൈമാൻ ഫൈസി"] = sulaaiman;
    siteAuthorsMap["സുലൈമാൻ-ഫൈസി"] = sulaaiman;
    siteAuthorsMap[cleanMalayalamText("സുലൈമാൻ ഫൈസി")] = sulaaiman;
}

function serializeAuthorsMap(map) {
    if (!map || typeof map !== "object") return "";
    try {
        const entries = Object.keys(map).sort().map(key => {
            const val = map[key] || {};
            return `${key}:${val.name || ""}:${val.photo || val.image || val.avatar || ""}`;
        });
        return entries.join("|");
    } catch (_) {
        return "";
    }
}

function refreshAuthorsInBackground() {
    const previousSig = serializeAuthorsMap(siteAuthorsMap);
    getAuthorsMap(db).then(map => {
        if (!map || typeof map !== "object" || Object.keys(map).length === 0) return;
        const nextSig = serializeAuthorsMap(map);
        siteAuthorsMap = map;
        if (nextSig === previousSig) return;
        if (!hasPersistedRealCache && !skeletonDismissed && allArticles.every(a => a._isFallback)) {
            return;
        }
        if (typeof renderFeed === 'function' && allArticles.length > 0) {
            renderFeed();
        }
    }).catch(() => {});
}
let currentCategory = "ALL";
let searchContentPromise = null;
let searchContentLoaded = false;
let siteCategories = getCachedCategories();
let siteCategoryById = new Map(siteCategories.map(category => [category.slug, category]));

function formatDisplayPillLabel(label) {
    const clean = String(label || "").trim();
    if (!clean) return "";
    // Convert ALL-CAPS ASCII labels (e.g. "ISLAMIC SCHOLARS") to Title Case for clean filter pills
    if (/^[A-Z0-9\s&/()-]+$/.test(clean) && clean.length > 2 && clean !== "ALL" && clean !== "FREE" && clean !== "PDF") {
        return clean.toLowerCase().replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
    }
    return clean;
}

function categoryLabel(cat) {
    const rawCat = !cat || String(cat).trim().toUpperCase() === "GENERAL" ? "HISTORY" : cat;
    const categoryId = slugifyCategory(rawCat);
    const category = siteCategoryById.get(categoryId);
    return formatDisplayPillLabel(category?.name || String(rawCat).trim());
}
window.categoryLabel = categoryLabel;

function getVisibleCategories(articles = allArticles) {
    const byId = new Map(siteCategories.filter(category => category.slug !== "general").map(category => [category.slug, category]));
    const knownIds = new Set(byId.keys());
    articles.forEach(article => {
        if (isBookEntity(article) || isChapterEntity(article) || !canViewerAccessRecord(article, currentAuthSession.isAdmin)) return;
        const slug = getArticleCategoryId(article);
        if (!slug || slug === "general" || knownIds.has(slug)) return;
        const name = String(article.category || "").trim() || slug;
        byId.set(slug, { id: slug, slug, name, order: Number.MAX_SAFE_INTEGER, visible: true });
        knownIds.add(slug);
    });
    return [...byId.values()].filter(category => category.visible !== false && category.slug !== "general").sort((a, b) =>
        a.order - b.order || a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    );
}

/**
 * Robust Malayalam Unicode text decoder to reverse CP437/Windows-1252/Latin1 mojibake corruption
 */
const CP437_MAP = {
    0x00C7: 0x80, 0x00FC: 0x81, 0x00E9: 0x82, 0x00E2: 0x83, 0x00E4: 0x84, 0x00E0: 0x85, 0x00E5: 0x86, 0x00E7: 0x87,
    0x00EA: 0x88, 0x00EB: 0x89, 0x00E8: 0x8A, 0x00EF: 0x8B, 0x00EE: 0x8C, 0x00EC: 0x8D, 0x00C4: 0x8E, 0x00C5: 0x8F,
    0x00C9: 0x90, 0x00E6: 0x91, 0x00C6: 0x92, 0x00F4: 0x93, 0x00F6: 0x94, 0x00F2: 0x95, 0x00FB: 0x96, 0x00F9: 0x97,
    0x00FF: 0x98, 0x00D6: 0x99, 0x00DC: 0x9A, 0x00A2: 0x9B, 0x00A3: 0x9C, 0x00A5: 0x9D, 0x20A7: 0x9E, 0x0192: 0x9F,
    0x00E1: 0xA0, 0x00ED: 0xA1, 0x00F3: 0xA2, 0x00FA: 0xA3, 0x00F1: 0xA4, 0x00D1: 0xA5, 0x00AA: 0xA6, 0x00BA: 0xA7,
    0x00BF: 0xA8, 0x2310: 0xA9, 0x00AC: 0xAA, 0x00BD: 0xAB, 0x00BC: 0xAC, 0x00A1: 0xAD, 0x00AB: 0xAE, 0x00BB: 0xAF,
    0x2591: 0xB0, 0x2592: 0xB1, 0x2593: 0xB2, 0x2502: 0xB3, 0x2524: 0xB4, 0x2561: 0xB5, 0x2562: 0xB6, 0x2556: 0xB7,
    0x2555: 0xB8, 0x2563: 0xB9, 0x2551: 0xBA, 0x2557: 0xBB, 0x255D: 0xBC, 0x255C: 0xBD, 0x255B: 0xBE, 0x2510: 0xBF,
    0x2514: 0xC0, 0x2534: 0xC1, 0x252C: 0xC2, 0x251C: 0xC3, 0x2500: 0xC4, 0x253C: 0xC5, 0x255E: 0xC6, 0x255F: 0xC7,
    0x255A: 0xC8, 0x2554: 0xC9, 0x2569: 0xCA, 0x2566: 0xCB, 0x2560: 0xCC, 0x2550: 0xCD, 0x256C: 0xCE, 0x2567: 0xCF,
    0x2568: 0xD0, 0x2564: 0xD1, 0x2565: 0xD2, 0x2559: 0xD3, 0x2558: 0xD4, 0x2552: 0xD5, 0x2553: 0xD6, 0x256B: 0xD7,
    0x256A: 0xD8, 0x2518: 0xD9, 0x250C: 0xDA, 0x2588: 0xDB, 0x2584: 0xDC, 0x258C: 0xDD, 0x2590: 0xDE, 0x2580: 0xDF,
    0x03B1: 0xE0, 0x00DF: 0xE1, 0x0393: 0xE2, 0x03C0: 0xE3, 0x03A3: 0xE4, 0x03C3: 0xE5, 0x00B5: 0xE6, 0x03C4: 0xE7,
    0x03A6: 0xE8, 0x0398: 0xE9, 0x03A9: 0xEA, 0x03B4: 0xEB, 0x221E: 0xEC, 0x03C6: 0xED, 0x03B5: 0xEE, 0x2229: 0xEF,
    0x2261: 0xF0, 0x00B1: 0xF1, 0x2265: 0xF2, 0x2264: 0xF3, 0x2320: 0xF4, 0x2321: 0xF5, 0x00F7: 0xF6, 0x2248: 0xF7,
    0x00B0: 0xF8, 0x2219: 0xF9, 0x00B7: 0xFA, 0x221A: 0xFB, 0x207F: 0xFC, 0x00B2: 0xFD, 0x25A0: 0xFE, 0x00A0: 0xFF
};

export function sanitizeMalayalamText(str) {
    if (!str || typeof str !== "string") return str;
    // Check if string contains CP437 mangling signatures like 'α' (0x03B1) or typical mojibake characters
    if (/[\u03B1\u03C0\u03C3\u03C4\u03C6\u221E\u2500-\u259F]/.test(str)) {
        try {
            const bytes = [];
            for (let i = 0; i < str.length; i++) {
                const code = str.charCodeAt(i);
                if (code <= 0x7F) {
                    bytes.push(code);
                } else if (CP437_MAP[code] !== undefined) {
                    bytes.push(CP437_MAP[code]);
                } else if (code <= 0xFF) {
                    bytes.push(code);
                } else {
                    bytes.push(0x3F); // fallback '?'
                }
            }
            const decoded = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
            if (decoded && !decoded.includes('\uFFFD')) {
                return decoded;
            }
        } catch(e) {
            console.warn("Failed CP437 decode attempt:", e);
        }
    }
    return str;
}

const COLD_SKELETON_SAFETY_MS = 2200;
const SKELETON_IMAGE_WAIT_MS = 1000;
const HOME_NAV_STATE_KEY = "nuqtha_home_nav_state_v1";
let initialLoaded = false;
try {
    initialLoaded = hasPersistedRealCache ||
        sessionStorage.getItem("nuqtha_initial_loaded") === "1" ||
        document.documentElement.classList.contains("initial-loaded");
} catch (_) {}
let skeletonDismissed = initialLoaded;
let skeletonHardCapTimer = null;

function markInitialLoaded() {
    initialLoaded = true;
    try {
        sessionStorage.setItem("nuqtha_initial_loaded", "1");
        if (hasPersistedRealCache || hasFirestoreContent || (Array.isArray(allArticles) && allArticles.some(item => item && !item._isFallback))) {
            localStorage.setItem(HOME_WARM_STORAGE_KEY, "1");
        }
    } catch (_) {}
    document.documentElement.classList.add("initial-loaded");
}

function dismissInitialSkeleton(immediate = false) {
    if (skeletonHardCapTimer) {
        clearTimeout(skeletonHardCapTimer);
        skeletonHardCapTimer = null;
    }
    markInitialLoaded();
    const skel = document.getElementById("nuqtha-initial-skeleton");
    if (!skel) {
        skeletonDismissed = true;
        return;
    }
    if (immediate) {
        skeletonDismissed = true;
        skel.style.opacity = "0";
        skel.style.display = "none";
        skel.hidden = true;
        return;
    }
    if (skeletonDismissed) return;
    skeletonDismissed = true;
    skel.style.opacity = "0";
    setTimeout(() => {
        skel.style.display = "none";
        skel.hidden = true;
    }, 320);
}

function waitForInitialHomeImages(maxWaitMs) {
    if (maxWaitMs <= 0) return Promise.resolve();
    const container = document.getElementById("feed-container");
    if (!container) return Promise.resolve();
    scanImages(container);
    return waitForContainerImages(container, maxWaitMs, 2);
}

function saveHomeNavState() {
    try {
        const payload = {
            category: currentCategory || "ALL",
            search: currentSearchQuery || "",
            scrollY: Math.max(0, Math.round(window.scrollY || window.pageYOffset || 0)),
            ts: Date.now()
        };
        sessionStorage.setItem(HOME_NAV_STATE_KEY, JSON.stringify(payload));
    } catch (_) {}
}

function readHomeNavState() {
    try {
        const raw = sessionStorage.getItem(HOME_NAV_STATE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return null;
        if (typeof parsed.ts === "number" && Date.now() - parsed.ts > 30 * 60 * 1000) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

function isBackForwardReturnNavigation() {
    try {
        const navEntry = typeof performance?.getEntriesByType === "function"
            ? performance.getEntriesByType("navigation")[0]
            : null;
        return navEntry?.type === "back_forward";
    } catch (_) {
        return false;
    }
}

window.addEventListener("pagehide", () => {
    saveHomeNavState();
    markInitialLoaded();
});

window.addEventListener("pageshow", (event) => {
    if (event.persisted || initialLoaded || hasPersistedRealCache || sessionStorage.getItem("nuqtha_initial_loaded") === "1") {
        dismissInitialSkeleton(true);
        const container = document.getElementById("feed-container");
        if (container) {
            if (container.children.length === 0 && allArticles.length > 0) {
                renderFeed({ force: true });
            } else {
                scanImages(container);
            }
        }
    }
});

let currentSearchQuery = "";

function initApp() {
    if (initialLoaded || hasPersistedRealCache || document.documentElement.classList.contains("initial-loaded")) {
        dismissInitialSkeleton(true);
    } else {
        const bootTime = typeof window.__nuqthaBootTime === "number" ? window.__nuqthaBootTime : Date.now();
        const remainingCap = Math.max(0, COLD_SKELETON_SAFETY_MS - (Date.now() - bootTime));
        skeletonHardCapTimer = setTimeout(() => {
            const container = document.getElementById("feed-container");
            if (container && container.children.length === 0 && allArticles.length > 0) {
                renderFeed({ force: true });
            }
            dismissInitialSkeleton(false);
        }, remainingCap);
    }

    setupThemeToggle();
    setupCategoryNav();
    setupBottomNav();
    setupArticlesDropdown();
    setupBooksNavLink();
    setupMoreDropdown();
    setupHomeLink();
    setupBrandSubtitleTypewriter();
    setupSidebarDrawer();
    setupDrawerProfileButton();
    setupSearch();
    setupLibraryView();
    setupGlobalCategoryBadges();
    const backReturn = isBackForwardReturnNavigation();
    const savedNavState = readHomeNavState();
    const hasExplicitRouteTarget = Boolean(
        new URLSearchParams(window.location.search).get("category") ||
        new URLSearchParams(window.location.search).get("cat") ||
        new URLSearchParams(window.location.search).get("view") ||
        (window.location.hash && window.location.hash !== "#home")
    );
    checkUrlCategory({ skipScroll: true, skipHistory: true });
    if (backReturn && savedNavState && !hasExplicitRouteTarget && savedNavState.category && savedNavState.category !== currentCategory) {
        switchToCategory(savedNavState.category, { skipHistory: true, skipScroll: true });
    }
    const dataPromise = initAppData();
    if (!authRefreshListenerBound && typeof window !== "undefined") {
        authRefreshListenerBound = true;
        window.addEventListener("nuqtha_auth_changed", async () => {
            try {
                const nextSession = await getCurrentAuthSession({ waitIfCached: false }).catch(() => null);
                const nextIsAdmin = Boolean(nextSession?.isAdmin && nextSession?.idToken);
                const nextUid = String(nextSession?.user?.uid || "");
                const prevUid = String(currentAuthSession?.user?.uid || "");
                if (nextIsAdmin !== Boolean(currentAuthSession?.isAdmin) || (nextIsAdmin && nextUid !== prevUid)) {
                    await initAppData({ forceRefresh: true });
                }
            } catch (_) {}
        });
    }
    if (hasPersistedRealCache || initialLoaded) {
        renderFeed();
        if (backReturn && savedNavState && Number(savedNavState.scrollY) > 0) {
            requestAnimationFrame(() => {
                window.scrollTo({ top: Number(savedNavState.scrollY) || 0, behavior: "auto" });
            });
        }
    }
    if (!skeletonDismissed) {
        dataPromise.finally(() => {
            if (skeletonDismissed) return;
            const container = document.getElementById("feed-container");
            if (container && container.children.length === 0 && allArticles.length > 0) {
                renderFeed({ force: true });
            }
            waitForInitialHomeImages(SKELETON_IMAGE_WAIT_MS).finally(() => {
                dismissInitialSkeleton(false);
                scheduleDeferredBootModules();
            });
        });
    } else {
        scheduleDeferredBootModules();
    }
    void renderFooterSocialLinks();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => runWithErrorBoundary("initApp", initApp));
} else {
    runWithErrorBoundary("initApp", initApp);
}

function setupBrandSubtitleTypewriter() {
    const container = document.getElementById("wuas-brand-subtitle");
    const typedEl = container?.querySelector("[data-wuas-brand-typed]");
    if (!container || !typedEl || container.dataset.typewriterBound === "true") return;
    container.dataset.typewriterBound = "true";

    const fullText = (container.dataset.fullText || typedEl.textContent || "Words Of Usthad Abu Shakir").trim();
    const REPEAT_INTERVAL_MS = 2 * 60 * 1000;
    const CHAR_DELAY_MS = 125;
    const prefersReducedMotion = typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    delete container.dataset.typing;

    if (prefersReducedMotion || !fullText) {
        typedEl.textContent = fullText;
        return;
    }

    let stepTimer = null;
    let repeatTimer = null;
    let runToken = 0;

    function clearTypingTimer() {
        if (stepTimer) {
            clearTimeout(stepTimer);
            stepTimer = null;
        }
    }

    function playTypewriter() {
        clearTypingTimer();
        const myToken = ++runToken;
        if (document.hidden) {
            typedEl.textContent = fullText;
            return;
        }

        let index = 0;
        typedEl.textContent = "";

        function typeNextChar() {
            if (myToken !== runToken) return;
            index += 1;
            typedEl.textContent = fullText.slice(0, index);
            if (index < fullText.length) {
                stepTimer = setTimeout(typeNextChar, CHAR_DELAY_MS);
            } else {
                stepTimer = null;
            }
        }

        stepTimer = setTimeout(typeNextChar, 180);
    }

    playTypewriter();
    repeatTimer = setInterval(playTypewriter, REPEAT_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && typedEl.textContent !== fullText && !stepTimer) {
            typedEl.textContent = fullText;
        }
    });

    window.addEventListener("pagehide", () => {
        clearTypingTimer();
        if (repeatTimer) {
            clearInterval(repeatTimer);
            repeatTimer = null;
        }
    }, { once: true });
}

/* ═══════════ Navbar Dropdown & Link Setup ═══════════ */
function setupArticlesDropdown() {
    const articlesBtn = document.getElementById("articles-dropdown-btn");
    const dropdown = document.getElementById("articles-dropdown-menu");
    const arrow = document.getElementById("articles-arrow");

    if (!articlesBtn || !dropdown) return;

    articlesBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Close more dropdown if open
        const moreDropdown = document.getElementById("more-categories-dropdown");
        if (moreDropdown && !moreDropdown.classList.contains("hidden")) {
            moreDropdown.classList.add("hidden");
            const moreArrow = document.getElementById("more-arrow");
            if (moreArrow) moreArrow.style.transform = "rotate(0deg)";
        }

        const isHidden = dropdown.classList.contains("hidden");
        dropdown.classList.toggle("hidden", !isHidden);
        if (arrow) arrow.style.transform = isHidden ? "rotate(180deg)" : "rotate(0deg)";
        articlesBtn.setAttribute("aria-expanded", isHidden ? "true" : "false");
    });

    document.addEventListener("click", (e) => {
        if (!articlesBtn.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.classList.add("hidden");
            if (arrow) arrow.style.transform = "rotate(0deg)";
            articlesBtn.setAttribute("aria-expanded", "false");
        }
    });

    dropdown.addEventListener("click", (e) => {
        const item = e.target.closest("[data-category]");
        if (item) {
            e.preventDefault();
            const cat = item.dataset.category;
            if (cat) {
                switchToCategory(cat);
                dropdown.classList.add("hidden");
                if (arrow) arrow.style.transform = "rotate(0deg)";
                articlesBtn.setAttribute("aria-expanded", "false");
            }
        }
    });
}

function setupBooksNavLink() {
    const booksLink = document.getElementById("nav-books-link");
    if (!booksLink) return;

    booksLink.addEventListener("click", (e) => {
        e.preventDefault();
        switchToCategory("BOOKS");
        document.getElementById("articles-dropdown-menu")?.classList.add("hidden");
        document.getElementById("more-categories-dropdown")?.classList.add("hidden");
    });
}

function renderDynamicMoreMenu(items) {
    const dropdown = document.getElementById("more-categories-dropdown");
    if (!dropdown) return;

    const list = Array.isArray(items) && items.length > 0 ? items : DEFAULT_FRONT_MORE_MENU;
    // Never expose Admin Portal links in public dynamic dropdown menus; auth-ui.js strictly controls admin links.
    const activeItems = list.filter(item => {
        if (!item || item.isActive === false) return false;
        const isAdminItem = (item.url && item.url.includes("admin.html")) || (item.label && item.label.toUpperCase().includes("ADMIN"));
        return !isAdminItem;
    });
    const sorted = activeItems.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

    dropdown.innerHTML = sorted.map((item) => {
        const icon = item.icon || "🔗";
        const targetAttr = item.targetBlank ? `target="_blank" rel="noopener noreferrer"` : "";

        return `
            <a href="${item.url || '#'}" ${targetAttr} class="more-dropdown-item flex items-center gap-2.5 px-4 py-2 hover:bg-sky-50 dark:hover:bg-white/10 text-xs font-bold text-[#0F172A] dark:text-white transition font-english">
                <span>${icon}</span>
                <span>${item.label || ''}</span>
            </a>
        `;
    }).join("");
}

function initDynamicMoreMenu() {
    // 1. Instant cache paint
    try {
        const cached = sessionStorage.getItem("nuqtha_more_menu");
        if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed) && parsed.length > 0) {
                renderDynamicMoreMenu(parsed);
                return;
            }
        }
    } catch (e) {}

    if (checkIsRateLimited({ scope: "background" })) {
        renderDynamicMoreMenu(DEFAULT_FRONT_MORE_MENU);
        return;
    }

    // 2. Fetch once from Firestore
    try {
        const menuDocRef = doc(db, "settings", "more_menu");
        getDoc(menuDocRef).then(snap => {
            if (snap && snap.exists()) {
                const data = snap.data();
                if (Array.isArray(data.items) && data.items.length > 0) {
                    try {
                        sessionStorage.setItem("nuqtha_more_menu", JSON.stringify(data.items));
                    } catch (_) {}
                    renderDynamicMoreMenu(data.items);
                    return;
                }
            }
            try { sessionStorage.setItem("nuqtha_more_menu", JSON.stringify(DEFAULT_FRONT_MORE_MENU)); } catch (_) {}
            renderDynamicMoreMenu(DEFAULT_FRONT_MORE_MENU);
        }).catch(() => {
            try { sessionStorage.setItem("nuqtha_more_menu", JSON.stringify(DEFAULT_FRONT_MORE_MENU)); } catch (_) {}
            renderDynamicMoreMenu(DEFAULT_FRONT_MORE_MENU);
        });
    } catch (_) {
        renderDynamicMoreMenu(DEFAULT_FRONT_MORE_MENU);
    }
}

function setupMoreDropdown() {
    const moreBtn = document.getElementById("more-categories-btn");
    const dropdown = document.getElementById("more-categories-dropdown");
    const arrow = document.getElementById("more-arrow");

    if (!moreBtn || !dropdown) return;

    // Load and listen to dynamic links from Firestore
    initDynamicMoreMenu();

    moreBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Close articles dropdown if open
        const artDropdown = document.getElementById("articles-dropdown-menu");
        if (artDropdown && !artDropdown.classList.contains("hidden")) {
            artDropdown.classList.add("hidden");
            const artArrow = document.getElementById("articles-arrow");
            if (artArrow) artArrow.style.transform = "rotate(0deg)";
        }

        const isHidden = dropdown.classList.contains("hidden");
        dropdown.classList.toggle("hidden", !isHidden);
        if (arrow) arrow.style.transform = isHidden ? "rotate(180deg)" : "rotate(0deg)";
        moreBtn.setAttribute("aria-expanded", isHidden ? "true" : "false");
    });

    document.addEventListener("click", (e) => {
        if (!moreBtn.contains(e.target) && !dropdown.contains(e.target)) {
            dropdown.classList.add("hidden");
            if (arrow) arrow.style.transform = "rotate(0deg)";
            moreBtn.setAttribute("aria-expanded", "false");
        }
    });

    dropdown.addEventListener("click", (e) => {
        const item = e.target.closest("[data-category]");
        if (item) {
            e.preventDefault();
            const cat = item.dataset.category;
            if (cat) {
                switchToCategory(cat);
                dropdown.classList.add("hidden");
                if (arrow) arrow.style.transform = "rotate(0deg)";
                moreBtn.setAttribute("aria-expanded", "false");
            }
        }
    });
}

function normalizeBookRefValue(value) {
    if (!value) return "";
    if (typeof value === "string" || typeof value === "number") {
        const trimmed = String(value).trim();
        return trimmed ? trimmed.split("/").pop() : "";
    }
    if (typeof value === "object") {
        return normalizeBookRefValue(
            value.id || value.bookId || value.docId || value.documentId ||
            value.reference || value.ref || value.path || value.slug || value.bookSlug || ""
        );
    }
    return "";
}

function isBookEntity(article) {
    if (!article) return false;
    if (isChapterEntity(article)) return false;
    const artType = String(article.type || "").trim().toUpperCase();
    if (artType === "BOOK" || artType === "FREE" || artType === "PREMIUM" || article.isBook === true) return true;
    const category = String(article.category || "").trim().toLowerCase();
    if (category === "premium book" || category === "book" || category === "books") return true;
    return false;
}

function isBookCoverItem(article) {
    return Boolean(article && isBookEntity(article) && !isChapterEntity(article));
}

function isBookPremium(book) {
    if (!book || typeof book !== "object") return false;
    return Boolean(
        book.type === "premium" ||
        book.bookType === "premium" ||
        book.accessType === "premium" ||
        book.isPremium === true ||
        book.category === "Premium Book" ||
        (typeof book.category === "string" && book.category.toLowerCase().includes("premium"))
    );
}

function isChapterEntity(article) {
    if (!article) return false;
    const artType = String(article.type || "").trim().toUpperCase();
    const category = String(article.category || "").trim().toLowerCase();
    if (
        article.isChapter === true ||
        artType === "CHAPTER" ||
        category === "chapter" ||
        (article.chapterIndex !== undefined && article.chapterIndex !== null && article.chapterIndex !== "") ||
        article._sourceCollection === "chapters" ||
        article._imageCollection === "chapters" ||
        /\/chapters\//i.test(String(article.path || article.refPath || ""))
    ) {
        return true;
    }

    const isExplicitBook = artType === "BOOK" || artType === "FREE" || artType === "PREMIUM" ||
        article.isBook === true || category === "premium book" || category === "book" || category === "books";
    if (isExplicitBook) return false;

    const selfId = String(article.id || "").trim();
    const linkedBookId = normalizeBookRefValue(article.bookId);
    const linkedParentBookId = normalizeBookRefValue(article.parentBookId);
    if ((linkedBookId && linkedBookId !== selfId) || (linkedParentBookId && linkedParentBookId !== selfId)) {
        return true;
    }
    if (article.book && normalizeBookRefValue(article.book) !== selfId) {
        return true;
    }

    const cleanSlug = String(article.slug || "").trim().replace(/^\/+|\/+$/g, "");
    if (/^story\/[^/]+\/[^/]+/i.test(cleanSlug)) {
        return true;
    }
    if (String(article.bookSlug || "").trim()) {
        return true;
    }
    return false;
}

function createBookChapterMatcher(items = []) {
    const bookChapterIds = getBookChapterIds(items);
    const bookIds = new Set();
    const bookSlugs = new Set();
    const bookTitles = new Set();
    const normalizeKey = value => String(value || "")
        .normalize("NFC")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");

    const knownChapterIds = new Set();
    const knownChapterSlugs = new Set();
    const knownChapterTitles = new Set([
        normalizeKey("അബ്ബാസിയ്യ ഖിലാഫത്തിന്റെ ഉദയം"),
        normalizeKey("ബൈതുൽ ഹിക്മയും ജ്ഞാന വിപ്ലവവും"),
        normalizeKey("ബൈത്തുൽ ഹിക്മയും ജ്ഞാന വിപ്ലവവും"),
        normalizeKey("ബഗ്ദാദിലെ സുവർണ്ണ യുഗം")
    ]);
    (Array.isArray(FALLBACK_BOOKS) ? FALLBACK_BOOKS : []).forEach(fb => {
        if (!fb) return;
        if (fb.id) bookIds.add(String(fb.id).trim());
        [fb.slug, fb.bookSlug].forEach(s => {
            const key = normalizeKey(s);
            if (key) bookSlugs.add(key);
        });
        [fb.title, fb.bookTitle, fb.bookName].forEach(t => {
            const key = normalizeKey(t);
            if (key) bookTitles.add(key);
        });
        if (Array.isArray(fb.chapters)) {
            fb.chapters.forEach(ch => {
                if (!ch || typeof ch !== "object") return;
                if (ch.id) knownChapterIds.add(String(ch.id).trim());
                const chSlug = normalizeKey(ch.slug);
                if (chSlug) knownChapterSlugs.add(chSlug);
                const chTitle = normalizeKey(ch.title);
                if (chTitle) knownChapterTitles.add(chTitle);
            });
        }
    });

    items.forEach(item => {
        if (!item || !isBookEntity(item)) return;
        const id = String(item.id || "").trim();
        if (id) bookIds.add(id);
        [item.slug, item.bookSlug].forEach(s => {
            const key = normalizeKey(s);
            if (key) bookSlugs.add(key);
        });
        [item.title, item.bookTitle, item.bookName].forEach(t => {
            const key = normalizeKey(t);
            if (key) bookTitles.add(key);
        });
    });

    return article => {
        if (!article) return false;
        if (isChapterEntity(article) || bookChapterIds.has(article.id)) return true;
        if (isBookEntity(article)) return false;

        const selfId = String(article.id || "").trim();
        if (selfId && knownChapterIds.has(selfId)) return true;
        const artSlugKey = normalizeKey(article.slug);
        if (artSlugKey && knownChapterSlugs.has(artSlugKey)) return true;
        const artTitleKey = normalizeKey(article.title);
        if (artTitleKey && knownChapterTitles.has(artTitleKey)) return true;

        const linkedIds = [normalizeBookRefValue(article.bookId), normalizeBookRefValue(article.parentBookId)].filter(Boolean);
        if (linkedIds.some(id => id !== selfId && bookIds.has(id))) return true;

        const articleBookSlug = normalizeKey(article.bookSlug);
        if (articleBookSlug && bookSlugs.has(articleBookSlug)) return true;

        const cleanSlug = String(article.slug || "").trim().replace(/^\/+|\/+$/g, "");
        const slugParts = cleanSlug.split("/").filter(Boolean);
        if (slugParts.length >= 2) {
            const prefixSlug = normalizeKey(slugParts[0] === "story" ? slugParts[1] : slugParts[0]);
            if (prefixSlug && bookSlugs.has(prefixSlug)) return true;
        }

        const linkedBookNames = [article.bookName, article.bookTitle, article.playlistName].map(normalizeKey).filter(Boolean);
        if (linkedBookNames.some(name => bookTitles.has(name))) return true;

        return false;
    };
}

function isSyntheticFallbackAppSet(items) {
    if (!Array.isArray(items) || items.length === 0) return false;
    if (items.every(item => item?._isFallback === true)) return true;
    let matches = 0;
    for (const item of items) {
        if (SYNTHETIC_FALLBACK_APP_IDS.has(String(item?.id || "").trim())) matches += 1;
    }
    return matches >= 4;
}

function isDeletedArticleRecord(article) {
    if (!article || typeof article !== "object" || isBookEntity(article)) return false;
    if (isExcludedPublicRecord(article)) return true;
    const id = String(article.id || "").trim();
    const permanentDeletedIds = new Set([
        "CT1yvXEEJIKiCFtpP5zW",
        "DQz4xGe5evx4dAzPT0pu",
        "dm6KW74DBcSQn3uf467X",
        "iMcQW3dyL1Es8LIL6CGg"
    ]);
    if (id && permanentDeletedIds.has(id)) return true;
    const slug = String(article.slug || "").trim().toLowerCase();
    const permanentDeletedSlugs = new Set([
        "columbus-history",
        "yathra",
        "srishtaavinte-drishtaantangalil-ninnu",
        "umarinte-thyaaga-jeevithavum-upadeshtaakkalum"
    ]);
    return Boolean(slug && permanentDeletedSlugs.has(slug));
}

function isExcludedDummyBookRecord(book) {
    if (!book) return false;
    if (isExcludedPublicRecord(book)) return true;
    const id = String(book.id || "").trim();
    const slug = String(book.slug || book.bookSlug || "").trim().toLowerCase();
    const title = String(book.title || "").trim();
    return id === "imamumaarude-jeevitham" || id === "badr-charitham" || id === "QLO71LUik9O7DTkQ7v3p" ||
        slug === "imamumaarude-jeevitham" || slug === "badr-charitham" ||
        title === "ഇമാമുമാരുടെ ജീവിതം" || title === "ഇമാമുമാരുടെ ചരിത്രം" || title === "ബദ്ർ ചരിത്രം";
}

function parseFiniteNumber(value) {
    if (value === null || value === undefined || value === "") return Number.POSITIVE_INFINITY;
    const n = Number(value);
    return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function getBookCoverItems(items) {
    if (!Array.isArray(items)) return [];
    const chapterIds = getBookChapterIds(items);
    const seenIds = new Set();
    const seenSlugs = new Set();
    const seenTitleBooks = [];

    const sortedItems = [...items].sort((a, b) => {
        const orderA = parseFiniteNumber(a.order);
        const orderB = parseFiniteNumber(b.order);
        if (orderA !== orderB) return orderA - orderB;
        const prioA = parseFiniteNumber(a.priority);
        const prioB = parseFiniteNumber(b.priority);
        if (prioA !== prioB) return prioA - prioB;
        const tsB = parseTimestampMillis(b.createdAt) || parseTimestampMillis(b.updatedAt) || parseTimestampMillis(b.date) || 0;
        const tsA = parseTimestampMillis(a.createdAt) || parseTimestampMillis(a.updatedAt) || parseTimestampMillis(a.date) || 0;
        return tsB - tsA;
    });

    return sortedItems.filter(book => {
        if (!canViewerAccessRecord(book, currentAuthSession.isAdmin) || !isBookEntity(book) || isChapterEntity(book) || chapterIds.has(book.id) || isExcludedDummyBookRecord(book) || isDeletedArticleRecord(book)) return false;
        const id = String(book.id || "").trim();
        const slug = String(book.slug || book.bookSlug || "").trim().toLowerCase();
        if ((id && seenIds.has(id)) || (slug && seenSlugs.has(slug)) ||
            seenTitleBooks.some(previous => areSameBookByTitle(previous, book))) return false;
        if (id) seenIds.add(id);
        if (slug) seenSlugs.add(slug);
        seenTitleBooks.push(book);
        return true;
    });
}

function updateMoreCategoriesMenu() {
    const categoryLinks = getVisibleCategories()
        .map(category => `
            <a href="${escapeHtml(categoryUrl(category.slug))}" data-category="${escapeHtml(category.slug)}" class="articles-dropdown-item flex items-center px-4 py-2 hover:bg-[#b4532c]/10 dark:hover:bg-white/10 text-xs font-bold text-[#1e1b18] dark:text-white transition font-english">
                <span>${escapeHtml(category.name)}</span>
            </a>
        `).join("");
    const container = document.getElementById("dynamic-articles-categories");
    if (container) container.innerHTML = categoryLinks;

    const drawerContainer = document.getElementById("drawer-dynamic-categories");
    if (drawerContainer) {
        drawerContainer.innerHTML = getVisibleCategories().map(category => `
            <a href="${escapeHtml(categoryUrl(category.slug))}" class="drawer-nav-item drawer-link" data-category="${escapeHtml(category.slug)}">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M6 5v15m12-15v15M3 20h18M9 9h6m-6 4h6"/></svg>
                <span>${escapeHtml(category.name)}</span>
            </a>
        `).join("");
        setDrawerCurrentLink([...document.querySelectorAll("#sidebar-drawer .drawer-nav-item")]
            .find(item => (item.dataset.category || "").toUpperCase() === currentCategory) || null);
    }
}

function setupGlobalCategoryBadges() {
    document.addEventListener("click", (e) => {
        const badge = e.target.closest(".category-glass-badge, .category-badge-pill, .carousel-card-cat, [data-badge-category], .category-pill-link, .show-more-pill, .articles-dropdown-item");
        if (badge) {
            const cat = badge.dataset.badgeCategory || badge.dataset.category;
            if (cat) {
                e.preventDefault();
                e.stopPropagation();
                switchToCategory(cat);
            }
        }
    });
}

function checkUrlCategory(options = {}) {
    const fromHistory = Boolean(options && (options.fromHistory || options.type === "popstate" || options.type === "hashchange"));
    const skipHistory = Boolean(options?.skipHistory || fromHistory);
    const skipScroll = Boolean(options?.skipScroll || fromHistory);
    const params = new URLSearchParams(window.location.search);
    const viewParam = params.get('view');
    const catParam = params.get('category') || params.get('cat');
    const hash = window.location.hash.replace(/^#/, '').trim();

    if (viewParam === 'saved' || hash.toLowerCase() === 'saved') {
        switchToCategory('SAVED', { skipHistory, skipScroll });
        return;
    }

    let targetCat = catParam || '';
    if (!targetCat && hash && hash !== 'home') {
        const hashClean = hash.replace(/^category=/, '').trim();
        if (hashClean.toLowerCase().startsWith('darses/') || hashClean.toLowerCase().startsWith('dars/')) {
            const folderPart = hashClean.split('/').slice(1).join('/').trim();
            try { selectedDarsFolderId = decodeURIComponent(folderPart); } catch (_) { selectedDarsFolderId = folderPart; }
            switchToCategory('DARSES', { skipHistory, skipScroll });
            return;
        }
        targetCat = hashClean;
    }

    if (targetCat) {
        let decoded = targetCat;
        try { decoded = decodeURIComponent(targetCat); } catch (_) {}
        const norm = normalizeCategoryName(decoded);
        const upper = norm ? norm.toUpperCase() : '';
        if (upper === 'BOOK' || upper === 'BOOKS') {
            switchToCategory('BOOKS', { skipHistory, skipScroll });
        } else if (upper === 'ARTICLES' || upper === 'ARTICLES_ALL') {
            switchToCategory('ARTICLES_ALL', { skipHistory, skipScroll });
        } else if (upper === 'VIDEO' || upper === 'VIDEOS') {
            switchToCategory('VIDEOS', { skipHistory, skipScroll });
        } else if (upper === 'DARS' || upper === 'DARSE' || upper === 'DARSES' || upper === 'CLASSES') {
            selectedDarsFolderId = "";
            switchToCategory('DARSES', { skipHistory, skipScroll });
        } else if (upper) {
            switchToCategory(upper, { skipHistory, skipScroll });
        }
    } else if (!hash || hash === 'home') {
        if (currentCategory !== 'ALL') {
            switchToCategory('ALL', { skipHistory, skipScroll });
        }
    }
}

window.addEventListener('hashchange', () => checkUrlCategory({ fromHistory: true }));
window.addEventListener('popstate', () => checkUrlCategory({ fromHistory: true }));

/* ═══════════ Light / Dark Mode Toggle ═══════════ */
function setupThemeToggle() {
    const themeBtn = document.getElementById("theme-toggle-btn");
    const sunIcon = document.getElementById("sun-icon");
    const moonIcon = document.getElementById("moon-icon");

    // Check saved preference or system preference
    const savedTheme = localStorage.getItem("nuqtha_theme");
    if (savedTheme === "dark") {
        document.body.classList.add("dark-mode");
        document.documentElement.classList.add("dark");
        document.documentElement.style.colorScheme = "dark";
        if (sunIcon) sunIcon.classList.remove("hidden");
        if (moonIcon) moonIcon.classList.add("hidden");
    } else {
        document.documentElement.classList.remove("dark");
        document.documentElement.style.colorScheme = "light";
    }

    if (themeBtn) {
        themeBtn.addEventListener("click", () => {
            const isDark = document.body.classList.toggle("dark-mode");
            document.documentElement.classList.toggle("dark", isDark);
            document.documentElement.style.colorScheme = isDark ? "dark" : "light";
            try {
                localStorage.setItem("nuqtha_theme", isDark ? "dark" : "light");
            } catch (err) {
                try {
                    sessionStorage.setItem("nuqtha_theme", isDark ? "dark" : "light");
                } catch (_) {}
            }

            if (isDark) {
                if (sunIcon) sunIcon.classList.remove("hidden");
                if (moonIcon) moonIcon.classList.add("hidden");
            } else {
                if (sunIcon) sunIcon.classList.add("hidden");
                if (moonIcon) moonIcon.classList.remove("hidden");
            }
        });
    }
}

/* ═══════════ Category Tab Switching ═══════════ */
// Ensure canonical & OG URL reflect current active domain
updatePageMeta();

function setupCategoryNav() {
    const links = document.querySelectorAll("#category-nav .nav-category-link:not(#more-categories-btn)");
    links.forEach(link => {
        if (!link) return;
        link.addEventListener("click", (e) => {
            e.preventDefault();
            const cat = link.dataset.category;
            if (cat) switchToCategory(cat);
        });
    });
}

function setupBottomNav() {
    const bottomNav = document.getElementById("wuas-bottom-nav");
    if (!bottomNav) return;
    bottomNav.querySelectorAll("[data-bottom-nav]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            const target = (btn.dataset.bottomNav || "").toUpperCase();
            if (target === "MORE") {
                document.getElementById("sidebar-toggle-btn")?.click();
                return;
            }
            if (target) {
                switchToCategory(target);
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        });
    });
}

function setupDrawerProfileButton() {
    const profileBtn = document.getElementById("drawer-profile-btn");
    if (!profileBtn) return;
    profileBtn.addEventListener("click", () => {
        document.getElementById("sidebar-close-btn")?.click();
        const userBtn = document.getElementById("header-user-btn");
        const signinBtn = document.getElementById("header-signin-btn");
        if (userBtn && !userBtn.classList.contains("hidden")) {
            const dropdownProfileBtn = document.getElementById("dropdown-profile-btn");
            if (dropdownProfileBtn) {
                dropdownProfileBtn.click();
            } else {
                userBtn.click();
            }
        } else if (signinBtn) {
            signinBtn.click();
        }
    });
}

function syncActiveNavState(upper) {
    document.querySelectorAll("#category-nav .nav-category-link").forEach(link => {
        const linkCat = (link.dataset.category || "").toUpperCase();
        if (linkCat) {
            link.classList.toggle("active", linkCat === upper);
            if (linkCat === upper) link.setAttribute("aria-current", "page");
            else link.removeAttribute("aria-current");
        }
    });

    document.querySelectorAll("#wuas-bottom-nav .wuas-bottom-item").forEach(btn => {
        const btnTarget = (btn.dataset.bottomNav || "").toUpperCase();
        const isActive = btnTarget === upper;
        btn.classList.toggle("active", isActive);
        if (isActive) btn.setAttribute("aria-current", "page");
        else btn.removeAttribute("aria-current");
    });
}

function setupHomeLink() {
    const homeLinks = document.querySelectorAll("#home-link, .brand-badge, .drawer-home-link");
    homeLinks.forEach(link => {
        link.addEventListener("click", event => {
            event.preventDefault();
            clearSearch(false);
            document.getElementById("articles-dropdown-menu")?.classList.add("hidden");
            document.getElementById("more-categories-dropdown")?.classList.add("hidden");
            document.getElementById("sidebar-close-btn")?.click();
            switchToCategory("ALL");
            window.scrollTo({ top: 0, behavior: "smooth" });
        });
    });
}

/* ═══════════ 3-Bar Sidebar Drawer Setup ═══════════ */
function setupSidebarDrawer() {
    const toggleBtn = document.getElementById("sidebar-toggle-btn");
    const closeBtn = document.getElementById("sidebar-close-btn");
    const backdrop = document.getElementById("sidebar-backdrop");
    const drawer = document.getElementById("sidebar-drawer");
    if (!drawer) return;
    let previousBodyOverflow = "";
    let isOpen = false;
    setDrawerCurrentLink([...drawer.querySelectorAll(".drawer-nav-item")]
        .find(item => (item.dataset.category || "").toUpperCase() === currentCategory) || null);

    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-hidden", "true");
    drawer.inert = true;

    function openDrawer() {
        if (isOpen) return;
        isOpen = true;
        previousBodyOverflow = document.body.style.overflow;
        drawer.inert = false;
        drawer.setAttribute("aria-hidden", "false");
        drawer.classList.add("drawer-open");
        if (backdrop) backdrop.classList.add("backdrop-active");
        document.body.style.overflow = "hidden";
        if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "true");
        drawer.querySelector(".drawer-link")?.focus({ preventScroll: true });
    }

    function closeDrawer() {
        if (!isOpen) return;
        isOpen = false;
        drawer.classList.remove("drawer-open");
        if (backdrop) backdrop.classList.remove("backdrop-active");
        document.body.style.overflow = previousBodyOverflow;
        drawer.setAttribute("aria-hidden", "true");
        drawer.inert = true;
        if (toggleBtn) {
            toggleBtn.setAttribute("aria-expanded", "false");
            toggleBtn.focus({ preventScroll: true });
        }
    }

    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "false");
    if (toggleBtn) toggleBtn.addEventListener("click", openDrawer);
    if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
    if (backdrop) backdrop.addEventListener("click", closeDrawer);

    drawer.addEventListener("click", event => {
        const link = event.target.closest("a");
        if (!link) return;
        const category = link.dataset.category;
        if (category) {
            event.preventDefault();
            switchToCategory(category);
        }
        if (link.id === "drawer-saved-link") setDrawerCurrentLink(link);
        closeDrawer();
    });

    document.addEventListener("keydown", (e) => {
        if (!isOpen) return;
        if (e.key === "Escape") {
            closeDrawer();
            return;
        }
        if (e.key !== "Tab") return;

        const focusable = [...drawer.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )].filter(element => !element.closest(".hidden") && element.getClientRects().length > 0);
        if (focusable.length === 0) {
            e.preventDefault();
            drawer.focus();
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
        }
    });
}

function setDrawerCurrentLink(link) {
    document.querySelectorAll("#sidebar-drawer .drawer-link[aria-current]").forEach(item => {
        item.removeAttribute("aria-current");
    });
    link?.setAttribute("aria-current", "page");
}

/* ═══════════ 3D Library View Switcher Setup ═══════════ */
function setupLibraryView() {
    const feed = document.getElementById("feed");
    const lib = document.getElementById("library");
    const drawerLibLink = document.getElementById("drawer-library-link");

    if (!feed || !lib) return;

    let mounted = false;

    async function showView(name) {
        const isLib = name === "library";
        feed.hidden = isLib;
        lib.hidden = !isLib;

        if (isLib) {
            setDrawerCurrentLink(drawerLibLink);
            if (window.location.hash !== "#library") {
                history.replaceState(null, null, "#library");
            }
            if (!mounted) {
                mounted = true;
                const { mountLibrary } = await import("./library.js");
                mountLibrary(lib);
            }
        } else {
            if (window.location.hash === "#library") {
                history.replaceState(null, null, "#home");
            }
        }
    }

    if (drawerLibLink) {
        drawerLibLink.addEventListener("click", () => {
            setDrawerCurrentLink(drawerLibLink);
            const closeBtn = document.getElementById("sidebar-close-btn");
            if (closeBtn) closeBtn.click();
            showView("library");
            lib.scrollIntoView({ behavior: "smooth" });
        });
    }

    window.showNuqthaView = showView;

    // Check if URL requests library view (e.g. #library or ?view=library)
    const urlParams = new URLSearchParams(window.location.search);
    if (window.location.hash === "#library" || urlParams.get("view") === "library") {
        showView("library");
    }
}

/* ═══════════ Real-Time Article Search Setup ═══════════ */
function setupSearch() {
    const searchToggleBtn = document.getElementById("header-search-btn");
    const searchContainer = document.getElementById("header-search-container");
    const headerInput = document.getElementById("header-search-input");
    const headerClearBtn = document.getElementById("header-search-clear");

    function onSearchChange(val) {
        currentSearchQuery = val;
        if (headerInput && headerInput.value !== val) headerInput.value = val;
        if (headerClearBtn) {
            headerClearBtn.classList.toggle("hidden", !val.trim());
        }
        renderFeed();
        if (val.trim() && !searchContentLoaded && !searchContentPromise) {
            searchContentPromise = fetchArticleSearchContent().then(contentById => {
                allArticles = allArticles.map(article => {
                    if (article.content) return article;
                    return { ...article, content: contentById.get(article.id) || "" };
                });
                searchContentLoaded = true;
                searchContentPromise = null;
                if (currentSearchQuery.trim()) renderFeed();
            }).catch(error => {
                console.warn("[NUQTHA App] Full-text search content could not be loaded.", error);
                searchContentPromise = null;
            });
        }
    }

    if (searchToggleBtn && searchContainer) {
        searchToggleBtn.addEventListener("click", () => {
            const isHidden = searchContainer.classList.contains("hidden");
            searchContainer.classList.toggle("hidden", !isHidden);
            if (isHidden && headerInput) {
                headerInput.focus();
            }
        });
    }

    if (headerInput) {
        headerInput.addEventListener("input", (e) => onSearchChange(e.target.value));
    }

    if (headerClearBtn) {
        headerClearBtn.addEventListener("click", () => clearSearch(true));
    }
}

function clearSearch(triggerRender = true) {
    currentSearchQuery = "";
    const headerInput = document.getElementById("header-search-input");
    const headerClearBtn = document.getElementById("header-search-clear");
    if (headerInput) headerInput.value = "";
    if (headerClearBtn) headerClearBtn.classList.add("hidden");
    if (triggerRender) renderFeed();
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

/* ═══════════ App Data Loader ═══════════ */
function restoreFallbackFields(article, fallbacksById, rawArticle = {}) {
    const isBook = isBookEntity(article);
    const titleKey = String(article.title || "").normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
    const fallback = fallbacksById.get(article.id) || fallbacksById.get(article.slug) || (isBook && article.bookSlug ? fallbacksById.get(article.bookSlug) : null) || (titleKey ? fallbacksById.get(`title:${titleKey}`) : null);
    if (!fallback) return article;
    const isMissing = value => value == null || String(value).trim() === "";
    const hasRawField = field => Object.prototype.hasOwnProperty.call(rawArticle, field);
    const imageUrl = getArticleImageUrl(article, "") || getArticleImageUrl(fallback, "");
    const thumbnailUrl = getArticleImageUrl({
        imageUrl: article.thumbnailUrl,
        coverUrl: article.thumbnail,
        coverImage: article.ogImage
    }, "") || getArticleImageUrl({
        imageUrl: fallback.thumbnailUrl,
        coverUrl: fallback.thumbnail,
        coverImage: fallback.ogImage
    }, "") || imageUrl;
    return {
        ...fallback,
        ...article,
        title: isMissing(article.title) || /^untitled(?: article| book)?$/i.test(article.title) ? fallback.title : article.title,
        author: isMissing(article.author) || /^(?:nuqtha|nuqtha press|nuqtha author)$/i.test(article.author) ? fallback.author : article.author,
        excerpt: isMissing(article.excerpt) ? fallback.excerpt : article.excerpt,
        content: isMissing(article.content) ? fallback.content : article.content,
        imageUrl,
        coverImage: imageUrl,
        coverUrl: imageUrl,
        cover: imageUrl,
        image: imageUrl,
        thumbnailUrl,
        thumbnail: thumbnailUrl,
        ogImage: thumbnailUrl,
        slug: isMissing(article.slug) ? fallback.slug : article.slug,
        bookSlug: isMissing(article.bookSlug) ? fallback.bookSlug : article.bookSlug,
        bookId: isMissing(article.bookId) ? (fallback.bookId || "") : article.bookId,
        parentBookId: isMissing(article.parentBookId) ? (fallback.parentBookId || "") : article.parentBookId,
        bookName: isMissing(article.bookName) ? (fallback.bookName || "") : article.bookName,
        bookTitle: isMissing(article.bookTitle) ? (fallback.bookTitle || "") : article.bookTitle,
        isChapter: article.isChapter === true || fallback.isChapter === true,
        type: fallback.isChapter === true ? "CHAPTER" : (isMissing(article.type) ? fallback.type : article.type),
        volume: hasRawField("volume") ? article.volume : fallback.volume,
        issue: hasRawField("issue") ? article.issue : fallback.issue,
        date: isMissing(article.date) ? fallback.date : article.date,
        chapters: Array.isArray(article.chapters) && article.chapters.length ? article.chapters : fallback.chapters
    };
}

export function initAppData(options = {}) {
    const forceRefresh = Boolean(options?.forceRefresh);
    if (forceRefresh) {
        appDataPromise = null;
    }
    if (appDataPromise) return appDataPromise;

    appDataPromise = (async () => {
        const hasStoredSession = Boolean(getCachedAuthUser()) ||
            (typeof sessionStorage !== "undefined" && sessionStorage.getItem(ADMIN_SESSION_KEY) === "true");
        if (hasStoredSession) {
            await waitForInitialAuthState(2200).catch(() => null);
        }
        const resolvedAuthSession = await getCurrentAuthSession({ waitIfCached: false }).catch(() => ({
            user: null,
            isAdmin: false,
            idToken: ""
        }));
        const isAdminViewer = Boolean(resolvedAuthSession?.isAdmin && resolvedAuthSession?.idToken);
        currentAuthSession = {
            user: resolvedAuthSession?.user || null,
            isAdmin: isAdminViewer,
            idToken: resolvedAuthSession?.idToken || ""
        };

        try {
            const cachedHit = readArticlesListCache({ allowExpired: true });
            if (cachedHit && Array.isArray(cachedHit.data) && cachedHit.data.length > 0) {
                const parsed = cachedHit.data;
                const hasNoAiStudio = !parsed.some(a =>
                    (a.imageUrl || "").includes("aistudio") ||
                    (a.thumbnailUrl || "").includes("aistudio") ||
                    (a.imageUrl || "").includes("og-cover.png") ||
                    (a.thumbnailUrl || "").includes("og-cover.png")
                );
                if (hasNoAiStudio && (!allArticles.length || allArticles.every(a => a._isFallback))) {
                    const cleanedLegacy = parsed.filter(a =>
                        isPubliclyPublished(a) && !isDeletedArticleRecord(a) && !isExcludedDummyBookRecord(a) && !isExcludedPublicRecord(a)
                    );
                    if (!isSyntheticFallbackAppSet(cleanedLegacy.filter(a => !isBookEntity(a)))) {
                        allArticles = cleanedLegacy;
                    }
                }
            }
        } catch (error) {
            console.warn("[NUQTHA App] Could not restore the article cache.", error);
        }

        const previousRealArticles = (Array.isArray(allArticles) ? allArticles : [])
            .filter(item => item && !item._isFallback && !SYNTHETIC_FALLBACK_APP_IDS.has(String(item.id || "").trim()) && canViewerAccessRecord(item, isAdminViewer));

        const publicLists = isAdminViewer
            ? await fetchPublicCollections({
                includeRestricted: true,
                authToken: currentAuthSession.idToken,
                forceRefresh: true
            })
            : await fetchPublicCollections({ forceRefresh });
        const resolvedCategories = await getCategories({ forceRefresh: false }).catch(error => {
            const msg = String(error?.code || error?.message || "").toLowerCase();
            if (!msg.includes("429") && !msg.includes("resource-exhausted") && !msg.includes("quota")) {
                console.warn("[NUQTHA App] Could not load Firestore categories.", error);
            }
            return getCachedCategories();
        });

        hasFirestoreContent = publicLists.hasFirestoreContent === true;

        const fallbacksById = new Map();
        const registerFallback = item => {
            if (!item || typeof item !== "object") return;
            if (item.id && !fallbacksById.has(item.id)) fallbacksById.set(item.id, item);
            if (item.slug && !fallbacksById.has(item.slug)) fallbacksById.set(item.slug, item);
            if (isBookEntity(item) && item.bookSlug && !fallbacksById.has(item.bookSlug)) fallbacksById.set(item.bookSlug, item);
            const normTitle = String(item.title || "").normalize("NFC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
            if (normTitle && !fallbacksById.has(`title:${normTitle}`)) fallbacksById.set(`title:${normTitle}`, item);
        };
        FALLBACK_ARTICLES.forEach(article => {
            registerFallback(article);
            if (Array.isArray(article.chapters)) {
                article.chapters.forEach(registerFallback);
            }
        });

        const scoreBookRecord = (record) => {
            if (!record || typeof record !== "object") return 0;
            let score = 0;
            const cover = getArticleImageUrl(record, "");
            if (cover) score += 40;
            if (record._hasDeferredImage) score += 15;
            if (Array.isArray(record.chapters) && record.chapters.length > 0) score += 25 + record.chapters.length * 4;
            if (Array.isArray(record.articleIds) && record.articleIds.length > 0) score += 20;
            const summaryText = String(record.introduction || record.intro || record.excerpt || record.content || "").trim();
            if (summaryText.length > 20) score += 15;
            if (record._imageCollection === "books" || record._sourceCollection === "books") score += 10;
            if (String(record.id || "").trim() === "CCReELqC4iHBquoiwEPf") score -= 100;
            return score;
        };

        const pickNonEmptyText = (...vals) => {
            for (const v of vals) {
                if (typeof v === "string" && v.trim() && !/^(?:untitled|തലക്കെട്ടില്ല)/i.test(v.trim())) return v;
            }
            return "";
        };

        const mergeRichBookRecord = (existingBook, incomingBook) => {
            if (!existingBook) return incomingBook;
            if (!incomingBook) return existingBook;
            const incomingScore = scoreBookRecord(incomingBook);
            const existingScore = scoreBookRecord(existingBook);
            const incomingUpdatedMs = parseTimestampMillis(incomingBook.updatedAt || incomingBook.publishedAt || incomingBook.createdAt);
            const existingUpdatedMs = parseTimestampMillis(existingBook.updatedAt || existingBook.publishedAt || existingBook.createdAt);
            const incomingWins = incomingScore !== existingScore
                ? incomingScore > existingScore
                : incomingUpdatedMs >= existingUpdatedMs;
            const primary = incomingWins ? incomingBook : existingBook;
            const secondary = incomingWins ? existingBook : incomingBook;
            const coverUrl = getArticleImageUrl(primary, "") || getArticleImageUrl(secondary, "");
            const thumbnailUrl = getArticleImageUrl({
                imageUrl: primary.thumbnailUrl, coverUrl: primary.thumbnail, thumbUrl: primary.thumbUrl, thumb: primary.thumb, coverImage: primary.ogImage
            }, "") || getArticleImageUrl({
                imageUrl: secondary.thumbnailUrl, coverUrl: secondary.thumbnail, thumbUrl: secondary.thumbUrl, thumb: secondary.thumb, coverImage: secondary.ogImage
            }, "") || coverUrl;
            const chapters = Array.isArray(primary.chapters) && primary.chapters.length > 0
                ? primary.chapters
                : (Array.isArray(secondary.chapters) ? secondary.chapters : []);
            const merged = normalizeArticleDoc({
                ...secondary,
                ...primary,
                title: pickNonEmptyText(primary.title, secondary.title),
                author: pickNonEmptyText(primary.author, secondary.author),
                excerpt: pickNonEmptyText(primary.excerpt, primary.introduction, secondary.excerpt, secondary.introduction),
                introduction: pickNonEmptyText(primary.introduction, primary.intro, secondary.introduction, secondary.intro),
                imageUrl: coverUrl,
                coverImage: coverUrl,
                coverUrl,
                thumbnailUrl,
                chapters
            }, primary.id || secondary.id);
            const preferSecondaryImageSource = !coverUrl && !primary._hasAnyImageField &&
                Boolean(secondary._hasAnyImageField || secondary._hasDeferredImage);
            merged._imageCollection = preferSecondaryImageSource
                ? (secondary._imageCollection || primary._imageCollection || "books")
                : (primary._imageCollection || secondary._imageCollection || "books");
            merged._imageDocId = preferSecondaryImageSource
                ? (secondary._imageDocId || secondary.id || primary._imageDocId || primary.id)
                : (primary._imageDocId || primary.id || secondary._imageDocId || secondary.id);
            merged._imageFallbackCollection = preferSecondaryImageSource
                ? (primary._imageCollection || "")
                : (secondary._imageCollection || "");
            merged._imageFallbackDocId = preferSecondaryImageSource
                ? (primary._imageDocId || primary.id || "")
                : (secondary._imageDocId || secondary.id || "");
            merged._hasAnyImageField = Boolean(coverUrl || primary._hasAnyImageField || secondary._hasAnyImageField);
            merged._hasDeferredImage = Boolean(!coverUrl && (primary._hasDeferredImage || secondary._hasDeferredImage));
            merged._isFallback = Boolean(primary._isFallback && secondary._isFallback);
            if (!merged.isChapter) {
                merged.type = "BOOK";
                merged.isBook = true;
            }
            return merged;
        };

        const publicRecords = isAdminViewer
            ? {
                articles: (Array.isArray(publicLists.articles) ? publicLists.articles : []).filter(item => canViewerAccessRecord(item, true)),
                books: (Array.isArray(publicLists.books) ? publicLists.books : []).filter(item => canViewerAccessRecord(item, true))
            }
            : filterPublicCollections(publicLists.articles, publicLists.books);
        const articlesAreFallback = Boolean(
            publicLists.articlesFromFallback === true ||
            (publicLists.articlesLive === false && isSyntheticFallbackAppSet(publicRecords.articles))
        );
        const booksAreFallback = Boolean(
            publicLists.booksFromFallback === true ||
            (publicLists.booksLive === false && publicRecords.books.every(b => b?._isFallback === true))
        );
        const rawArticlesList = publicRecords.articles
            .filter(article => !isDeletedArticleRecord(article) && !isExcludedDummyBookRecord(article) && !isExcludedPublicRecord(article))
            .map(article => {
                const normalized = restoreFallbackFields(normalizeArticleDoc({
                    ...article,
                    title: sanitizeMalayalamText(article.title),
                    author: sanitizeMalayalamText(article.author),
                    excerpt: sanitizeMalayalamText(article.excerpt),
                    content: sanitizeMalayalamText(article.content),
                    playlistName: sanitizeMalayalamText(article.playlistName)
                }, article.id), fallbacksById, article);
                return {
                    ...normalized,
                    _isFallback: Boolean(article._isFallback || articlesAreFallback),
                    _imageCollection: article._imageCollection || "articles",
                    _imageDocId: article._imageDocId || article.id,
                    _hasAnyImageField: typeof article._hasAnyImageField === "boolean" ? article._hasAnyImageField : Boolean(getArticleImageUrl(article, "")),
                    _hasDeferredImage: Boolean(!getArticleImageUrl(normalized, "") && article._hasDeferredImage)
                };
            });

        const rawBooksList = publicRecords.books
            .filter(bookData => !isDeletedArticleRecord(bookData) && !isExcludedDummyBookRecord(bookData) && !isExcludedPublicRecord(bookData))
            .map(bookData => {
                const articleRecord = rawArticlesList.find(article =>
                    article.id === bookData.id ||
                    (bookData.slug && article.slug === bookData.slug) ||
                    (isBookEntity(article) && areSameBookByTitle(article, bookData))
                );
                const bookItem = normalizeArticleDoc({
                    ...bookData,
                    title: sanitizeMalayalamText(bookData.title),
                    author: sanitizeMalayalamText(bookData.author),
                    excerpt: sanitizeMalayalamText(bookData.excerpt)
                }, bookData.id);
                bookItem._isFallback = Boolean(bookData._isFallback || booksAreFallback);
                bookItem._imageCollection = bookData._imageCollection || "books";
                bookItem._imageDocId = bookData._imageDocId || bookData.id;
                bookItem._hasAnyImageField = typeof bookData._hasAnyImageField === "boolean" ? bookData._hasAnyImageField : Boolean(getArticleImageUrl(bookData, ""));
                bookItem._hasDeferredImage = Boolean(!getArticleImageUrl(bookItem, "") && bookData._hasDeferredImage);
                if (!bookItem.isChapter) {
                    bookItem.type = "BOOK";
                    bookItem.isBook = true;
                }
                const mergedBook = articleRecord
                    ? mergeRichBookRecord(articleRecord, bookItem)
                    : bookItem;
                const restored = restoreFallbackFields(mergedBook, fallbacksById, bookData);
                restored._isFallback = Boolean(bookItem._isFallback && (!articleRecord || articleRecord._isFallback));
                return restored;
            });

        const previousRealArticlesOnly = previousRealArticles.filter(item =>
            !isBookEntity(item) && !isDeletedArticleRecord(item) && !isExcludedDummyBookRecord(item) && !isExcludedPublicRecord(item)
        );
        const previousRealBooksOnly = previousRealArticles.filter(item =>
            isBookEntity(item) && !isChapterEntity(item) && !isDeletedArticleRecord(item) && !isExcludedDummyBookRecord(item) && !isExcludedPublicRecord(item)
        );

        const activeArticlesList = (articlesAreFallback && previousRealArticlesOnly.length > 0)
            ? previousRealArticlesOnly
            : rawArticlesList;
        const activeBooksList = (booksAreFallback && previousRealBooksOnly.length > 0)
            ? previousRealBooksOnly
            : rawBooksList;

        const fallbackArticlePool = activeArticlesList.length > 0
            ? []
            : (previousRealArticlesOnly.length > 0
                ? previousRealArticlesOnly
                : FALLBACK_ARTICLE_ITEMS.map(article => ({ ...normalizeArticleDoc(article, article.id), _isFallback: true })));

        const existingBookPool = activeBooksList.length > 0
            ? activeBooksList
            : previousRealBooksOnly;
        const missingFallbackBooks = FALLBACK_BOOKS
            .filter(fbBook => !existingBookPool.some(existing =>
                existing.id === fbBook.id ||
                (fbBook.slug && (existing.slug === fbBook.slug || existing.bookSlug === fbBook.slug)) ||
                areSameBookByTitle(existing, fbBook)
            ))
            .map(book => ({ ...normalizeArticleDoc(book, book.id), _isFallback: true }));
        const fallbackBookPool = activeBooksList.length > 0
            ? missingFallbackBooks
            : (previousRealBooksOnly.length > 0
                ? [...previousRealBooksOnly, ...missingFallbackBooks]
                : FALLBACK_BOOKS.map(book => ({ ...normalizeArticleDoc(book, book.id), _isFallback: true })));

        const combined = [...fallbackArticlePool, ...fallbackBookPool];
        activeArticlesList.forEach(article => {
            article._isFallback = Boolean(article._isFallback);
            const existingIndex = combined.findIndex(item => item.id === article.id || (article.slug && item.slug === article.slug));
            if (existingIndex < 0) combined.push(article);
            else if (isBookEntity(article) || isBookEntity(combined[existingIndex])) {
                combined[existingIndex] = mergeRichBookRecord(combined[existingIndex], article);
            } else {
                combined[existingIndex] = { ...combined[existingIndex], ...article };
            }
        });
        activeBooksList.forEach(book => {
            book._isFallback = Boolean(book._isFallback);
            const existingIndex = combined.findIndex(article =>
                article.id === book.id ||
                (book.slug && article.slug === book.slug && isBookEntity(article)) ||
                (isBookEntity(article) && areSameBookByTitle(article, book))
            );
            if (existingIndex < 0) combined.push(book);
            else combined[existingIndex] = mergeRichBookRecord(combined[existingIndex], book);
        });

        const bookByIdMap = new Map(combined.filter(isBookEntity).map(b => [b.id, b]));
        const publishedCombined = combined.filter(item => {
            const parentRefId = typeof item.bookId === "string" ? item.bookId : (typeof item.parentBookId === "string" ? item.parentBookId : "");
            const parentBook = parentRefId ? (bookByIdMap.get(parentRefId) || null) : null;
            return canViewerAccessRecord(item, isAdminViewer, parentBook) &&
                !isDeletedArticleRecord(item) &&
                !isExcludedDummyBookRecord(item) &&
                !isExcludedPublicRecord(item);
        });
        const cachedCategories = getCachedCategories();
        const baseCategories = (Array.isArray(resolvedCategories) && resolvedCategories.length > 0)
            ? resolvedCategories
            : cachedCategories;
        siteCategories = baseCategories.length > 0
            ? baseCategories
            : mergeCategoryOptions([], publishedCombined, [
                { slug: "history", name: "History", order: 1, visible: true },
                { slug: "study", name: "Study", order: 2, visible: true }
            ]);
        siteCategoryById = new Map(siteCategories.map(category => [category.slug, category]));

        const standalone = publishedCombined.filter(a => !isBookEntity(a) && !isChapterEntity(a));
        const booksAndChapters = publishedCombined.filter(a => isBookEntity(a) || isChapterEntity(a));
        allArticles = sortArticles([...deduplicateHomeArticles(standalone), ...booksAndChapters]);
        const realToCache = allArticles.filter(item => !item._isFallback && !isExcludedPublicRecord(item) && isPubliclyPublished(item));
        if (realToCache.length > 0) {
            hasPersistedRealCache = true;
            safeCacheArticles(realToCache, {
                metaVersion: publicLists.metaVersion,
                versionTs: publicLists.versionTs,
                metaUpdatedAtMs: publicLists.metaUpdatedAtMs,
                maxUpdatedAtMs: publicLists.maxUpdatedAtMs
            });
        }
        appDataPromiseSettled = true;
        renderFeed({ force: forceRefresh });
        if (Array.isArray(publicLists.edgeAuthors) && publicLists.edgeAuthors.length > 0) {
            publicLists.edgeAuthors.forEach(authorDoc => {
                if (!authorDoc || !authorDoc.name) return;
                const key = cleanMalayalamText(authorDoc.name);
                const slug = slugifyAuthor(authorDoc.slug || authorDoc.id || authorDoc.name);
                const merged = {
                    ...authorDoc,
                    photoUrl: authorDoc.photoUrl || (siteAuthorsMap?.[slug]?.photoUrl || siteAuthorsMap?.[key]?.photoUrl || "")
                };
                if (!siteAuthorsMap) siteAuthorsMap = {};
                if (slug) siteAuthorsMap[slug] = merged;
                if (key) siteAuthorsMap[key] = merged;
                if (authorDoc.id) siteAuthorsMap[authorDoc.id] = merged;
            });
        }
        setTimeout(() => refreshAuthorsInBackground(), 1800);
    })().catch(error => {
        console.error("[NUQTHA App] Could not load articles and books.", error);
        if (!Array.isArray(allArticles)) {
            allArticles = [];
        }
        if (!siteCategories.length) {
            siteCategories = getCachedCategories();
            if (!siteCategories.length) {
                siteCategories = mergeCategoryOptions([], allArticles, [
                    { slug: "history", name: "History", order: 1, visible: true },
                    { slug: "study", name: "Study", order: 2, visible: true }
                ]);
            }
            siteCategoryById = new Map(siteCategories.map(category => [category.slug, category]));
        }
        renderFeed();
    });

    return appDataPromise;
}
window.initAppData = initAppData;
export const listenForArticles = initAppData;

function decodeFirestoreFields(fields) {
    return Object.fromEntries(
        Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)])
    );
}

function decodeFirestoreValue(value) {
    if (!value || typeof value !== "object") return value;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("bytesValue" in value) return value.bytesValue;
    if ("geoPointValue" in value) return value.geoPointValue;
    if ("arrayValue" in value) {
        return (value.arrayValue.values || []).map(decodeFirestoreValue);
    }
    if ("mapValue" in value) {
        return decodeFirestoreFields(value.mapValue.fields || {});
    }
    return value;
}

function mergeArticles(...articleGroups) {
    const articlesById = new Map();
    articleGroups.flat().forEach(article => articlesById.set(article.id, article));
    return sortArticles(Array.from(articlesById.values()));
}

function sortArticles(articles) {
    return articles.sort((a, b) => {
        const timestampB = parseTimestampMillis(b.createdAt)
            || parseTimestampMillis(b.updatedAt)
            || parseTimestampMillis(b.date)
            || 0;
        const timestampA = parseTimestampMillis(a.createdAt)
            || parseTimestampMillis(a.updatedAt)
            || parseTimestampMillis(a.date)
            || 0;
        return timestampB - timestampA;
    });
}

/* ═══════════ Render Feed ═══════════ */

function computeFeedRenderSignature() {
    const categoryKey = (siteCategories || []).map(c => `${c.slug}:${c.name}:${c.visible !== false}`).join(",");
    const articleKey = (allArticles || []).map(a => {
        if (!a) return "";
        const img = getHomeCardImageUrl(a, "") || getArticleImageUrl(a, "");
        const authorPhoto = (a.authorPhoto) || getAuthorPhoto(a.author || "", siteAuthorsMap) || "";
        return [
            a.id || "",
            a.slug || "",
            a.title || "",
            a.status || "",
            a.category || "",
            a.placement || "",
            a.priority ?? "",
            a.order ?? "",
            a.updatedAt ?? a.createdAt ?? a.date ?? "",
            img,
            authorPhoto,
            a._isFallback ? "fb" : "live"
        ].join("~");
    }).join("|");
    return `${currentCategory}::${(currentSearchQuery || "").trim()}::${currentAuthSession?.isAdmin ? "admin" : "pub"}::${categoryKey}::${articleKey}`;
}

function renderFeed(options = {}) {
    const container = document.getElementById("feed-container");
    if (!container) return false;

    const forceRender = Boolean(options?.force);
    const nextSignature = computeFeedRenderSignature();
    if (!forceRender && lastRenderedFeedSignature === nextSignature && container.children.length > 0) {
        updateMoreCategoriesMenu();
        scanImages(container);
        return false;
    }

    updateMoreCategoriesMenu();

    const isHomeMode = !(currentSearchQuery && currentSearchQuery.trim()) && currentCategory === "ALL";
    const feedMain = document.getElementById("feed");
    if (feedMain) feedMain.classList.toggle("wuas-home-mode", isHomeMode);
    document.body.classList.toggle("wuas-home-active", isHomeMode);

    return runWithErrorBoundary("renderFeed", () => {
        if (currentSearchQuery && currentSearchQuery.trim()) {
            renderSearchFeed(container, currentSearchQuery.trim());
        } else if (currentCategory === "ALL") {
            renderHomeFeed(container);
        } else if (currentCategory === "ARTICLES_ALL" || currentCategory === "VIDEOS" || currentCategory === "DARSES") {
            renderWuasSectionFeed(container, currentCategory);
        } else if (currentCategory === "BOOKS" || currentCategory === "BOOK") {
            renderBooksCategoryFeed(container);
        } else if (currentCategory === "SAVED") {
            renderSavedFeed(container);
        } else {
            renderCategoryFeed(container, currentCategory);
        }

        lastRenderedFeedSignature = nextSignature;
        scanImages(container);
        attachCardListeners();
        attachShowMoreListeners();
        setupWuasHeroCarousel();
        return true;
    }, container);
}

/* ═══════════ Saved Articles Library Feed ═══════════ */
function renderSavedFeed(container) {
    let savedIds = [];
    try {
        savedIds = JSON.parse(localStorage.getItem("nuqtha_saved_books") || "[]");
    } catch (_) {}

    const matched = allArticles.filter(art =>
        savedIds.includes(art.id) &&
        !isDeletedArticleRecord(art) &&
        !isExcludedDummyBookRecord(art) &&
        !isExcludedPublicRecord(art)
    );

    let html = `
        <div class="mb-6 flex items-center justify-between pb-3 border-b border-[#ebdccb] dark:border-white/10">
            <div>
                <h2 class="text-xl sm:text-2xl font-black font-['Anek_Malayalam'] text-[#1e1b18] dark:text-white">സേവ് ചെയ്ത ലേഖനങ്ങൾ (Saved Articles)</h2>
                <p class="text-xs text-[#8c7a6b] dark:text-slate-400 font-english">${matched.length} saved in your library</p>
            </div>
            <button type="button" id="back-from-saved-btn" class="px-3.5 py-1.5 rounded-full bg-black/5 dark:bg-white/10 text-xs font-bold font-english uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 hover:bg-[#b4532c] hover:text-white transition cursor-pointer">
                &larr; All Articles
            </button>
        </div>
    `;

    if (matched.length === 0) {
        html += `
        <div class="text-center py-16 px-4 space-y-4 max-w-md mx-auto">
            <div class="w-16 h-16 mx-auto rounded-3xl bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 flex items-center justify-center text-3xl shadow-xs">
                🔖
            </div>
            <h3 class="text-lg sm:text-xl font-bold font-['Anek_Malayalam'] text-[#1e1b18] dark:text-white">സേവ് ചെയ്ത ലേഖനങ്ങളില്ല</h3>
            <p class="text-xs text-[#8c7a6b] dark:text-slate-400 font-['Anek_Malayalam'] leading-relaxed">
                നിങ്ങൾ ഇതുവരെ ലേഖനങ്ങളൊന്നും സേവ് ചെയ്തിട്ടില്ല. ലേഖന പേജിലെ സേവ് (Save) ബട്ടൺ ക്ലിക്ക് ചെയ്ത് ഇവിടെ സൂക്ഷിക്കാം.
            </p>
            <div class="pt-2">
                <button type="button" id="browse-articles-empty-btn" class="px-5 py-2.5 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white text-xs font-bold font-english uppercase tracking-wider transition shadow cursor-pointer">
                    Browse All Articles
                </button>
            </div>
        </div>
        `;
    } else {
        html += buildFeaturedCard(matched[0], true);
        if (matched.length > 1) {
            html += `<div class="category-cards-list space-y-3 mt-4">`;
            matched.slice(1).forEach(art => {
                html += buildCompactRecentCard(art);
            });
            html += `</div>`;
        }
    }

    container.innerHTML = html;
    const backBtn = document.getElementById("back-from-saved-btn");
    if (backBtn) backBtn.addEventListener("click", () => switchToCategory("ALL"));
    const emptyBtn = document.getElementById("browse-articles-empty-btn");
    if (emptyBtn) emptyBtn.addEventListener("click", () => switchToCategory("ALL"));
}

/* ═══════════ Search Feed: Displays matching articles ═══════════ */
function renderSearchFeed(container, query) {
    const lower = query.toLowerCase();
    const bookChapterIds = getBookChapterIds(allArticles);
    const matchesBookChapter = createBookChapterMatcher(allArticles);
    const matched = allArticles.filter(art => {
        if (isBookEntity(art) || isChapterEntity(art) || bookChapterIds.has(art.id) || matchesBookChapter(art)) return false;
        const title = (art.title || "").toLowerCase();
        const author = (art.author || "").toLowerCase();
        const excerpt = (art.excerpt || "").toLowerCase();
        const content = (art.content || "").toLowerCase();
        const cat = (art.category || "").toLowerCase();
        return title.includes(lower) || author.includes(lower) || excerpt.includes(lower) || content.includes(lower) || cat.includes(lower);
    });

    let html = `
    <div class="search-result-banner flex items-center justify-between p-3.5 mb-5 rounded-2xl bg-white/80 dark:bg-[#12141d]/80 backdrop-blur-md border border-[#ebdccb] dark:border-white/10 shadow-sm">
        <div class="flex items-center gap-2">
            <svg class="w-4 h-4 text-[#b4532c]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
            <span class="text-xs font-bold text-[#1e1b18] dark:text-[#f1f5f9]">തിരഞ്ഞ ഫലങ്ങൾ: <strong class="text-[#b4532c]">"${escapeHtml(query)}"</strong></span>
            <span class="text-xs text-[#8c7a6b] dark:text-[#94a3b8]">(${matched.length} ലേഖനങ്ങൾ)</span>
        </div>
        <button id="clear-search-result-btn" class="text-xs font-bold text-[#b4532c] hover:text-[#923e1b] dark:text-[#f87171] transition flex items-center gap-1 font-english">
            <span>&times; CLEAR</span>
        </button>
    </div>
    `;

    if (matched.length === 0) {
        html += `
        <div class="article-glass-card p-10 sm:p-14 text-center cursor-default space-y-4">
            <div class="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 mx-auto flex items-center justify-center">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
            </div>
            <h3 class="text-base sm:text-lg font-bold text-[#1e1b18] dark:text-white">തിരഞ്ഞ വാക്കിന് അനുയോജ്യമായ ലേഖനങ്ങൾ ലഭ്യമല്ല</h3>
            <p class="text-xs text-[#8c7a6b] dark:text-[#94a3b8] max-w-sm mx-auto">മറ്റൊരു വാക്ക് നൽകി വീണ്ടും തിരഞ്ഞുനോക്കുക അല്ലെങ്കിൽ എല്ലാ ലേഖനങ്ങളിലേക്കും മടങ്ങുക.</p>
            <button id="empty-search-reset-btn" class="mt-2 px-5 py-2.5 rounded-full bg-[#b4532c] text-white text-xs font-bold hover:bg-[#923e1b] transition shadow-md font-english">
                VIEW ALL ARTICLES
            </button>
        </div>
        `;
    } else {
        html += buildFeaturedCard(matched[0], true);
        if (matched.length > 1) {
            html += `<div class="category-cards-list space-y-3 mt-4">`;
            matched.slice(1).forEach(art => {
                html += buildCompactRecentCard(art);
            });
            html += `</div>`;
        }
    }

    container.innerHTML = html;
    const clearResultBtn = document.getElementById("clear-search-result-btn");
    if (clearResultBtn) clearResultBtn.addEventListener("click", () => clearSearch(true));
    const emptyResetBtn = document.getElementById("empty-search-reset-btn");
    if (emptyResetBtn) emptyResetBtn.addEventListener("click", () => clearSearch(true));
}

function normalizeMalayalamChillu(text) {
    return String(text || "")
        .normalize("NFC")
        .replace(/\u0D7A/g, "\u0D23\u0D4D") // ൺ -> ണ്
        .replace(/\u0D7B/g, "\u0D28\u0D4D") // ൻ -> ന്
        .replace(/\u0D7C/g, "\u0D30\u0D4D") // ർ -> ര്
        .replace(/\u0D7D/g, "\u0D32\u0D4D") // ൽ -> ല്
        .replace(/\u0D7E/g, "\u0D33\u0D4D") // ൾ -> ള്
        .replace(/\u0D7F/g, "\u0D15\u0D4D") // ൿ -> ക്
        .replace(/[\u200B-\u200D\uFEFF]/g, ""); // ZWJ, ZWNJ, BOM
}

function getCanonicalTitleStem(raw) {
    let s = normalizeMalayalamChillu(raw)
        .toLowerCase()
        .replace(/[;:\x27",.\-–—!()?[\]{}]/g, " ")
        .replace(/\bയുദ്ധ[ംങ്‌]?\b/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const words = s.split(" ").filter(w => w.length > 1).map(w => {
        return w.replace(/[\u0D02\u0D41\u0D42\u0D4D\u0D3E-\u0D4C]+$/g, "");
    }).filter(Boolean);
    return words.join(" ");
}

function getCanonicalSlugStem(raw) {
    let s = String(raw || "")
        .normalize("NFC")
        .toLowerCase()
        .replace(/^https?:\/\/[^/]+/i, "")
        .replace(/^\/+|\/+$/g, "");
    s = s.replace(/^story\/[^/]+\//, "").replace(/^story\//, "");
    s = s.replace(/uhud/g, "uhd")
         .replace(/-?yuddham-?/g, "-")
         .replace(/kuttashsheri/g, "kuttasseri")
         .replace(/-+/g, "-")
         .replace(/^-|-$/g, "");
    return s;
}

function getHomeArticleKeys(article) {
    if (!article) return [];
    const keys = [];
    const id = String(article.id || "").trim();
    const slug = String(article.slug || "").trim().normalize("NFC").toLowerCase();
    const title = stripMarkdown(article.title || "")
        .normalize("NFC")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();

    if (id) keys.push(`id:${id}`);
    if (slug) keys.push(`slug:${slug}`);
    if (title) keys.push(`title:${getArticleCategoryId(article)}:${title}`);

    const cleanTitle = normalizeMalayalamChillu(title)
        .replace(/[;:\x27",.\-–—!()?[\]{}]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (cleanTitle) {
        keys.push(`title:${cleanTitle}`);
    }
    const titleStem = getCanonicalTitleStem(title);
    if (titleStem && titleStem.length >= 6) {
        keys.push(`titlestem:${titleStem}`);
    }
    const slugStem = getCanonicalSlugStem(slug);
    if (slugStem && slugStem.length >= 6) {
        keys.push(`slugstem:${slugStem}`);
    }
    return keys;
}

function getHomeArticleImageScore(article) {
    if (getArticleImageUrl(article, "")) return 2;
    return getDeferredImageAttributes(article) ? 1 : 0;
}

function attachDuplicateImageFallbacks(winner, loser) {
    if (!winner || !loser || !loser._imageCollection || !loser._imageDocId) return;
    const primaryKey = winner._imageCollection && winner._imageDocId
        ? `${winner._imageCollection}:${winner._imageDocId}`
        : "";
    const pairs = [];
    const pushPair = (col, id) => {
        if (!col || !id) return;
        const pair = `${col}:${id}`;
        if (pair === primaryKey || pairs.includes(pair)) return;
        pairs.push(pair);
    };
    pushPair(winner._imageFallbackCollection, winner._imageFallbackDocId);
    if (Array.isArray(winner._imageFallbacks)) {
        winner._imageFallbacks.forEach(pair => {
            const idx = String(pair || "").indexOf(":");
            if (idx > 0) pushPair(pair.slice(0, idx), pair.slice(idx + 1));
        });
    }
    pushPair(loser._imageCollection, loser._imageDocId);
    pushPair(loser._imageFallbackCollection, loser._imageFallbackDocId);
    if (Array.isArray(loser._imageFallbacks)) {
        loser._imageFallbacks.forEach(pair => {
            const idx = String(pair || "").indexOf(":");
            if (idx > 0) pushPair(pair.slice(0, idx), pair.slice(idx + 1));
        });
    }
    if (pairs.length > 0) {
        const idx = pairs[0].indexOf(":");
        winner._imageFallbackCollection = pairs[0].slice(0, idx);
        winner._imageFallbackDocId = pairs[0].slice(idx + 1);
        winner._imageFallbacks = pairs;
    }
}

function mergeDuplicateArticleFields(winner, loser) {
    if (!winner || !loser) return winner;
    const winnerScore = getHomeArticleImageScore(winner);
    const loserScore = getHomeArticleImageScore(loser);
    if (loserScore > winnerScore) {
        ["imageUrl", "coverImage", "coverUrl", "cover", "image", "thumbnailUrl", "thumbnail", "ogImage"].forEach(field => {
            if (loser[field] && !winner[field]) winner[field] = loser[field];
        });
    } else {
        ["imageUrl", "coverImage", "coverUrl", "cover", "image", "thumbnailUrl", "thumbnail", "ogImage"].forEach(field => {
            if (!winner[field] && loser[field]) winner[field] = loser[field];
        });
    }

    attachDuplicateImageFallbacks(winner, loser);

    if ((loser.title || "").length > (winner.title || "").length && !loser.title.endsWith("...")) {
        winner.title = loser.title;
    }
    if (!winner.content && loser.content) winner.content = loser.content;
    if (!winner.excerpt && loser.excerpt) winner.excerpt = loser.excerpt;
    if (!winner.author && loser.author) winner.author = loser.author;
    if (!winner.date && loser.date) winner.date = loser.date;
    return winner;
}

function deduplicateHomeArticles(articles) {
    const uniqueArticles = [];
    const articleIndexByKey = new Map();

    articles.forEach(article => {
        const keys = getHomeArticleKeys(article);
        const duplicateIndex = keys
            .map(key => articleIndexByKey.get(key))
            .find(index => index !== undefined);
        if (duplicateIndex === undefined) {
            const index = uniqueArticles.push({ ...article }) - 1;
            keys.forEach(key => articleIndexByKey.set(key, index));
            return;
        }

        const previous = uniqueArticles[duplicateIndex];
        if (getHomeArticleImageScore(article) > getHomeArticleImageScore(uniqueArticles[duplicateIndex])) {
            uniqueArticles[duplicateIndex] = { ...previous, ...article };
            mergeDuplicateArticleFields(uniqueArticles[duplicateIndex], previous);
        } else {
            mergeDuplicateArticleFields(uniqueArticles[duplicateIndex], article);
        }
        keys.forEach(key => articleIndexByKey.set(key, duplicateIndex));
    });

    return uniqueArticles;
}

/* ─── WUAS Section Classifier & Builders ─── */
function getWuasStandaloneArticles(articles = allArticles) {
    const bookChapterIds = getBookChapterIds(articles);
    const matchesBookChapter = createBookChapterMatcher(articles);
    const isChapter = article => isChapterEntity(article) || bookChapterIds.has(article.id) || matchesBookChapter(article);
    const isBookCoverItem = article => isBookEntity(article) && !isChapter(article);
    return deduplicateHomeArticles(articles.filter(a =>
        !isDarsClassDoc(a) &&
        !isBookCoverItem(a) && !isChapter(a) &&
        canViewerAccessRecord(a, currentAuthSession.isAdmin) &&
        siteCategoryById.get(getArticleCategoryId(a))?.visible !== false
    ));
}

function getWuasSectionItems(kind, articles = allArticles) {
    const standalone = getWuasStandaloneArticles(articles);
    if (kind === "BOOKS") {
        return getBookCoverItems(articles);
    }
    if (kind === "ARTICLES_ALL") {
        return standalone;
    }
    if (kind === "VIDEOS") {
        return standalone.filter(item => {
            const cat = String(item.category || "").toLowerCase();
            const type = String(item.type || "").toLowerCase();
            const tags = Array.isArray(item.tags) ? item.tags.join(" ").toLowerCase() : String(item.tags || "").toLowerCase();
            const hasVideoUrl = Boolean(
                item.videoUrl ||
                item.youtubeUrl ||
                item.mediaUrl ||
                item.externalUrl ||
                extractYouTubeVideoId(item.content || "")
            );
            return hasVideoUrl || /\b(video|videos|lecture|lectures|youtube|watch)\b/.test(`${cat} ${type} ${tags}`);
        });
    }
    if (kind === "DARSES") {
        return standalone.filter(item => {
            const cat = String(item.category || "").toLowerCase();
            const type = String(item.type || "").toLowerCase();
            const tags = Array.isArray(item.tags) ? item.tags.join(" ").toLowerCase() : String(item.tags || "").toLowerCase();
            return /\b(dars|darse|darses|class|classes|course|courses|study.?circle|halqa)\b/.test(`${cat} ${type} ${tags}`);
        });
    }
    return standalone;
}

function buildWuasHeroCarousel(slidesArticles) {
    if (!slidesArticles || slidesArticles.length === 0) return "";

    const total = slidesArticles.length;
    const slidesHtml = slidesArticles.map((art, index) => {
        const cleanTitle = stripMarkdown(art.title || "").trim() || "WUAS Featured";
        const isBook = isBookEntity(art);
        const hasSlotSource = hasPendingOrImmediateCardImage(art);
        const heroImg = buildCardImageMarkup(
            art,
            "wuas-banner-img",
            cleanTitle,
            960,
            540,
            index === 0,
            isBook ? "/cover-placeholder.svg" : ""
        );
        const href = getStoryUrl(art) || "#";

        return `
        <a href="${escapeHtml(href)}" class="wuas-banner-slide" data-hero-index="${index}" data-id="${escapeHtml(art.id || "")}" draggable="false">
            <div class="wuas-banner-media nuqtha-img-slot${hasSlotSource ? "" : " is-image-empty"}">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${heroImg}
            </div>
            <div class="wuas-banner-scrim" aria-hidden="true"></div>
            <div class="wuas-banner-caption">
                ${buildAdminStatusBadgeHtml(art)}
                <h2 class="wuas-banner-title">${escapeHtml(cleanTitle)}</h2>
            </div>
        </a>`;
    }).join("");

    const navArrowsHtml = total > 1
        ? `<button type="button" class="wuas-banner-arrow wuas-banner-arrow--prev" id="wuas-banner-prev" aria-label="Previous highlight">
               <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7"/></svg>
           </button>
           <button type="button" class="wuas-banner-arrow wuas-banner-arrow--next" id="wuas-banner-next" aria-label="Next highlight">
               <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>
           </button>`
        : "";

    const insideDotsHtml = total > 1
        ? `<div class="wuas-banner-indicators" id="wuas-banner-indicators" aria-hidden="true">
               ${slidesArticles.map((_, i) => `<span class="wuas-banner-pip${i === 0 ? " is-active" : ""}"></span>`).join("")}
           </div>`
        : "";

    return `
    <section class="wuas-banner-section" id="wuas-banner-section" aria-label="Featured highlights">
        <div class="wuas-banner-carousel">
            <div class="wuas-banner-track" id="wuas-banner-track">${slidesHtml}</div>
            ${navArrowsHtml}
            ${insideDotsHtml}
        </div>
    </section>`;
}

function buildWuasFeatureBlocks() {
    const shortcuts = [
        {
            id: "ARTICLES_ALL",
            modifier: "articles",
            label: "Articles",
            icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5A2.5 2.5 0 0 1 7.5 2H17a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7.5A2.5 2.5 0 0 1 5 19.5v-15Z"/><path d="M9 7.5h6M9 11.5h6M9 15.5h4"/></svg>`
        },
        {
            id: "BOOKS",
            modifier: "books",
            label: "Books",
            icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 5.5A2.5 2.5 0 0 1 5 3h5.5a2 2 0 0 1 2 2v15a2 2 0 0 0-2-2H5a2.5 2.5 0 0 0-2.5 2.5v-15Z"/><path d="M21.5 5.5A2.5 2.5 0 0 0 19 3h-5.5a2 2 0 0 0-2 2v15a2 2 0 0 1 2-2H19a2.5 2.5 0 0 1 2.5 2.5v-15Z"/></svg>`
        },
        {
            id: "VIDEOS",
            modifier: "videos",
            label: "Videos",
            icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.5" width="19" height="15" rx="3.5"/><path d="m10 9.5 5 2.5-5 2.5v-5Z" fill="currentColor" stroke="none"/></svg>`
        },
        {
            id: "DARSES",
            modifier: "darses",
            label: "Darses",
            icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="M6 10.5V16c0 1.8 2.7 3 6 3s6-1.2 6-3v-5.5"/></svg>`
        }
    ];

    return `
    <section class="wuas-shortcuts-section" id="wuas-explore" aria-label="Explore WUAS">
        <div class="wuas-shortcuts-grid">
            ${shortcuts.map(item => `
                <button type="button" class="wuas-shortcut-item" data-wuas-category="${item.id}" aria-label="${item.label}">
                    <span class="wuas-shortcut-circle wuas-shortcut-circle--${item.modifier}" aria-hidden="true">${item.icon}</span>
                    <span class="wuas-shortcut-label">${item.label}</span>
                </button>
            `).join("")}
        </div>
    </section>`;
}

function setupWuasHeroCarousel() {
    if (wuasHeroAutoTimer) {
        clearInterval(wuasHeroAutoTimer);
        wuasHeroAutoTimer = null;
    }

    const track = document.getElementById("wuas-banner-track");
    if (!track) return;

    const slides = Array.from(track.querySelectorAll(".wuas-banner-slide"));
    if (slides.length <= 1) return;

    const pips = Array.from(document.querySelectorAll("#wuas-banner-indicators .wuas-banner-pip"));
    const prevBtn = document.getElementById("wuas-banner-prev");
    const nextBtn = document.getElementById("wuas-banner-next");
    const prefersReducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const scrollBehavior = prefersReducedMotion ? "auto" : "smooth";

    function getActiveIndex() {
        const slideWidth = track.clientWidth || 1;
        return Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / slideWidth)));
    }

    function syncIndicators(index) {
        pips.forEach((pip, i) => {
            pip.classList.toggle("is-active", i === index);
        });
    }

    function goToSlide(index) {
        const bounded = (index + slides.length) % slides.length;
        track.scrollTo({ left: bounded * track.clientWidth, behavior: scrollBehavior });
        syncIndicators(bounded);
    }

    let scrollTick = null;
    track.addEventListener("scroll", () => {
        if (scrollTick) cancelAnimationFrame(scrollTick);
        scrollTick = requestAnimationFrame(() => syncIndicators(getActiveIndex()));
    }, { passive: true });

    if (prevBtn) {
        prevBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            goToSlide(getActiveIndex() - 1);
        });
    }
    if (nextBtn) {
        nextBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            goToSlide(getActiveIndex() + 1);
        });
    }

    function startAuto() {
        if (prefersReducedMotion) return;
        stopAuto();
        wuasHeroAutoTimer = setInterval(() => {
            if (!document.body.contains(track)) {
                stopAuto();
                return;
            }
            goToSlide(getActiveIndex() + 1);
        }, 5500);
    }

    function stopAuto() {
        if (wuasHeroAutoTimer) {
            clearInterval(wuasHeroAutoTimer);
            wuasHeroAutoTimer = null;
        }
    }

    track.addEventListener("touchstart", stopAuto, { passive: true });
    track.addEventListener("mouseenter", stopAuto);
    track.addEventListener("mouseleave", startAuto);
    track.addEventListener("touchend", () => setTimeout(startAuto, 4000), { passive: true });

    startAuto();
}

function extractYouTubeVideoId(rawUrl) {
    const str = String(rawUrl || "");
    const match = str.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    return match ? match[1] : "";
}

function getItemDirectExternalUrl(item) {
    const direct = item?.videoUrl || item?.youtubeUrl || item?.mediaUrl || item?.externalUrl || item?.telegramUrl || "";
    if (direct && /^https?:\/\//i.test(String(direct).trim())) return String(direct).trim();
    const bodyMatch = String(item?.content || "").match(/https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be|t\.me|telegram\.me)\/[^\s"'<>]+/i);
    return bodyMatch ? bodyMatch[0] : "";
}


function readSavedArticleIds() {
    try {
        const raw = JSON.parse(localStorage.getItem(SAVED_ARTICLES_KEY) || "[]");
        return Array.isArray(raw) ? raw.filter(Boolean) : [];
    } catch (_) {
        return [];
    }
}

function toggleSavedArticleId(articleId) {
    if (!articleId) return false;
    const saved = readSavedArticleIds();
    const idx = saved.indexOf(articleId);
    let isNowSaved = false;
    if (idx >= 0) {
        saved.splice(idx, 1);
        isNowSaved = false;
    } else {
        saved.unshift(articleId);
        isNowSaved = true;
    }
    try {
        localStorage.setItem(SAVED_ARTICLES_KEY, JSON.stringify(saved));
    } catch (_) {}
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("wuas:saved-changed", { detail: { count: saved.length, articleId, saved: isNowSaved } }));
    }
    return isNowSaved;
}


function renderDarsFolderIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>`;
}

function renderDarsTelegramSvg() {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.6c.2-.9-.6-1.6-1.4-1.3L2.8 10.2c-.9.3-.9 1.6 0 1.9l4.5 1.5 1.7 5.3c.3.8 1.3 1 1.9.4l2.5-2.4 4.6 3.4c.8.6 1.8.1 2-.8l1.9-14.9ZM9.5 13.8l-.6 3.4-1.1-3.6 9.3-6.2-7.6 6.4Z"/></svg>`;
}

function renderPlayCircleIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
}

function renderExternalArrowSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>`;
}

function renderBookmarkIconSvg(filled = false) {
    return `<svg viewBox="0 0 24 24" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.2L5 21V4a1 1 0 0 1 1-1Z"/></svg>`;
}

function buildDarsSkeletonCards() {
    return `
    <div class="wuas-dars-folder-grid" aria-busy="true" aria-label="Loading Darses">
        ${[0, 1, 2, 3].map(() => `
            <div class="wuas-dars-skeleton-card">
                <div class="wuas-dars-skel-box wuas-dars-skel-icon"></div>
                <div class="wuas-dars-skel-lines">
                    <div class="wuas-dars-skel-box wuas-dars-skel-title"></div>
                    <div class="wuas-dars-skel-box wuas-dars-skel-sub"></div>
                </div>
            </div>`).join("")}
    </div>`;
}

function buildVideosSkeletonGrid() {
    return `
    <div class="wuas-videos-grid" aria-busy="true" aria-label="Loading Videos">
        ${[0, 1, 2, 3, 4, 5].map(() => `
            <div class="wuas-video-skeleton">
                <div class="wuas-dars-skel-box wuas-video-skel-thumb"></div>
                <div class="wuas-video-skel-body">
                    <div class="wuas-dars-skel-box wuas-dars-skel-title"></div>
                    <div class="wuas-dars-skel-box wuas-dars-skel-sub"></div>
                </div>
            </div>`).join("")}
    </div>`;
}

function attachDarsThumbnailFallbacks(scope) {
    if (!scope) return;
    scope.querySelectorAll("img.wuas-dars-yt-img").forEach(img => {
        let step = 0;
        img.addEventListener("error", () => {
            const ytId = img.dataset.ytId || "";
            step += 1;
            if (ytId && step === 1 && img.src.includes("hqdefault.jpg")) {
                img.src = `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`;
                return;
            }
            img.classList.add("hidden");
            const fallbackEl = img.parentElement?.querySelector("[data-dars-thumb-fallback]");
            if (fallbackEl) fallbackEl.classList.remove("hidden");
        });
    });
    scope.querySelectorAll("img.wuas-dars-folder-cover").forEach(img => {
        img.addEventListener("error", () => {
            img.classList.add("hidden");
            const fallbackEl = img.parentElement?.querySelector("[data-dars-folder-fallback]");
            if (fallbackEl) fallbackEl.classList.remove("hidden");
        }, { once: true });
    });
}

function resolveBestYouTubeVideoThumb(rawThumb, ytId) {
    const cleanThumb = String(rawThumb || "").trim();
    if (ytId && (!cleanThumb || /\/(?:hqdefault|sddefault|default)\.jpg(?:[?#]|$)/i.test(cleanThumb))) {
        return `https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg`;
    }
    if (cleanThumb) return cleanThumb;
    return ytId ? `https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg` : "";
}

function attachVideoThumbnailFallbacks(scope) {
    if (!scope) return;
    scope.querySelectorAll("img.wuas-video-img").forEach(img => {
        let step = 0;
        const showFallback = () => {
            img.classList.add("hidden");
            const fallbackEl = img.parentElement?.querySelector("[data-video-fallback]");
            if (fallbackEl) fallbackEl.classList.remove("hidden");
        };
        const tryNextThumb = () => {
            const ytId = img.dataset.ytId || "";
            step += 1;
            if (ytId && step === 1 && /maxresdefault\.jpg/i.test(img.src)) {
                img.src = `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`;
                return;
            }
            if (ytId && step === 2 && !/mqdefault\.jpg/i.test(img.src)) {
                img.src = `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`;
                return;
            }
            showFallback();
        };
        img.addEventListener("error", tryNextThumb);
        img.addEventListener("load", () => {
            // YouTube returns a 120x90 grey placeholder when maxresdefault is unavailable
            if (/maxresdefault\.jpg/i.test(img.src) && img.naturalWidth > 0 && img.naturalWidth <= 120 && img.naturalHeight <= 90) {
                tryNextThumb();
            }
        });
        if (img.complete) {
            if (img.naturalWidth === 0) {
                tryNextThumb();
            } else if (/maxresdefault\.jpg/i.test(img.src) && img.naturalWidth <= 120 && img.naturalHeight <= 90) {
                tryNextThumb();
            }
        }
    });
}

let activeInlineVideoState = null;

function stopActiveInlineVideo() {
    if (!activeInlineVideoState) return;
    const { cardEl, thumbEl, triggerEl, originalThumbHtml, playingClass, controlsEl, panelEl, actionEl, originalActionHtml, type } = activeInlineVideoState;
    activeInlineVideoState = null;

    if (type === "dars-inline") {
        if (panelEl && panelEl.parentNode) {
            panelEl.remove();
        }
        if (triggerEl) {
            triggerEl.setAttribute("aria-expanded", "false");
            triggerEl.classList.remove("is-active");
        }
        if (actionEl && originalActionHtml !== undefined) {
            actionEl.innerHTML = originalActionHtml;
        }
        if (cardEl && playingClass) {
            cardEl.classList.remove(playingClass);
        }
        return;
    }

    if (controlsEl && controlsEl.parentNode) {
        controlsEl.remove();
    }
    if (thumbEl) {
        thumbEl.innerHTML = originalThumbHtml;
        thumbEl.classList.remove("is-inline-playing");
        attachVideoThumbnailFallbacks(thumbEl);
    }
    if (cardEl) {
        cardEl.querySelectorAll("[data-inline-play]").forEach(el => {
            el.classList.remove("hidden");
            el.setAttribute("aria-expanded", "false");
        });
        if (playingClass) cardEl.classList.remove(playingClass);
    } else if (triggerEl) {
        triggerEl.classList.remove("hidden");
        triggerEl.setAttribute("aria-expanded", "false");
    }
}

function isAudioMediaUrl(rawUrl = "") {
    const clean = String(rawUrl || "").trim();
    if (!clean) return false;
    return /\.(?:mp3|m4a|aac|ogg|oga|wav|opus|webm)(?:[?#].*)?$/i.test(clean);
}

function renderInlineCollapseIconSvg() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 15l-6-6-6 6"/></svg>`;
}

function mountInlineDarsPlayer({ itemEl, triggerEl, url, audioUrl = "", title = "Dars Class", classId = "", folderId = "", partNum = "" }) {
    if (!itemEl || !triggerEl) return false;
    if (activeInlineVideoState && activeInlineVideoState.type === "dars-inline" && activeInlineVideoState.cardEl === itemEl) {
        stopActiveInlineVideo();
        return false;
    }

    stopActiveInlineVideo();

    const safeDirectUrl = sanitizeHttpsUrl(url || "");
    const safeAudioUrl = sanitizeHttpsUrl(audioUrl || "") || (isAudioMediaUrl(safeDirectUrl) ? safeDirectUrl : "");
    const ytParsed = parseYouTubeUrl(safeDirectUrl);
    const isYT = ytParsed.valid;
    const isTG = !isYT && isTelegramUrl(safeDirectUrl);
    const safeYtId = isYT ? encodeURIComponent(String(ytParsed.videoId || "").trim()) : "";
    const safePlaylistId = isYT ? encodeURIComponent(String(ytParsed.playlistId || "").trim()) : "";

    let embedSrc = "";
    if (isYT && safeYtId) {
        embedSrc = `https://www.youtube-nocookie.com/embed/${safeYtId}?autoplay=1&rel=0&modestbranding=1`;
    } else if (isYT && safePlaylistId) {
        embedSrc = `https://www.youtube-nocookie.com/embed/videoseries?list=${safePlaylistId}&autoplay=1&rel=0&modestbranding=1`;
    }

    const ytFallbackUrl = isYT
        ? (sanitizeHttpsUrl(ytParsed.canonicalUrl || "") || safeDirectUrl || (safeYtId ? `https://www.youtube.com/watch?v=${safeYtId}` : ""))
        : safeDirectUrl;

    const panelEl = document.createElement("div");
    panelEl.className = "wuas-dars-inline-panel";
    panelEl.setAttribute("role", "region");
    panelEl.setAttribute("aria-label", `${title} player`);

    const headerEl = document.createElement("div");
    headerEl.className = "wuas-dars-inline-header";

    const labelEl = document.createElement("span");
    labelEl.className = "wuas-dars-inline-label";
    labelEl.textContent = partNum ? `Part ${partNum}` : (isYT ? "Video Player" : (safeAudioUrl ? "Audio Player" : "Class Link"));

    const actionsEl = document.createElement("div");
    actionsEl.className = "wuas-dars-inline-actions";

    if (ytFallbackUrl) {
        const extLink = document.createElement("a");
        extLink.href = ytFallbackUrl;
        extLink.target = "_blank";
        extLink.rel = "noopener noreferrer";
        extLink.className = "wuas-dars-inline-ext-link";
        extLink.textContent = isYT ? "YouTube ↗" : (isTG ? "Telegram ↗" : "Open ↗");
        extLink.setAttribute("aria-label", isYT ? `Open ${title} on YouTube` : `Open ${title} in a new tab`);
        actionsEl.appendChild(extLink);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wuas-dars-inline-close-btn";
    closeBtn.setAttribute("aria-label", "Collapse player");
    closeBtn.innerHTML = `<span aria-hidden="true">Close</span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`;
    closeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        stopActiveInlineVideo();
    });
    actionsEl.appendChild(closeBtn);

    headerEl.appendChild(labelEl);
    headerEl.appendChild(actionsEl);
    panelEl.appendChild(headerEl);

    if (embedSrc) {
        const mediaWrap = document.createElement("div");
        mediaWrap.className = "wuas-dars-inline-media";

        const iframe = document.createElement("iframe");
        iframe.className = "wuas-dars-inline-iframe";
        iframe.src = embedSrc;
        iframe.title = title || "YouTube Video Player";
        iframe.setAttribute("frameborder", "0");
        iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen");
        iframe.setAttribute("allowfullscreen", "");
        iframe.allowFullscreen = true;
        iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
        mediaWrap.appendChild(iframe);
        panelEl.appendChild(mediaWrap);

        const hintEl = document.createElement("p");
        hintEl.className = "wuas-dars-inline-hint";
        hintEl.innerHTML = `Playback blocked? <a href="${escapeHtml(ytFallbackUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-dars-inline-hint-link">Watch directly on YouTube ↗</a>`;
        panelEl.appendChild(hintEl);
    } else if (safeAudioUrl) {
        const audioWrap = document.createElement("div");
        audioWrap.className = "wuas-dars-inline-audio-wrap";

        const audioEl = document.createElement("audio");
        audioEl.className = "wuas-dars-inline-audio";
        audioEl.controls = true;
        audioEl.autoplay = true;
        audioEl.preload = "none";
        audioEl.src = safeAudioUrl;
        audioEl.setAttribute("aria-label", title || "Dars Audio Player");
        audioWrap.appendChild(audioEl);
        panelEl.appendChild(audioWrap);
    } else {
        const fallbackWrap = document.createElement("div");
        fallbackWrap.className = "wuas-dars-inline-fallback";
        const msg = document.createElement("p");
        msg.className = "wuas-dars-inline-fallback-text";
        msg.textContent = isTG
            ? "This class is hosted on Telegram and cannot be embedded inline."
            : "This class cannot be embedded inline. Open it directly using the button below.";
        fallbackWrap.appendChild(msg);
        if (ytFallbackUrl) {
            const openBtn = document.createElement("a");
            openBtn.href = ytFallbackUrl;
            openBtn.target = "_blank";
            openBtn.rel = "noopener noreferrer";
            openBtn.className = "wuas-dars-inline-fallback-btn";
            openBtn.textContent = isTG ? "Open on Telegram ↗" : "Open Class Link ↗";
            fallbackWrap.appendChild(openBtn);
        }
        panelEl.appendChild(fallbackWrap);
    }

    itemEl.appendChild(panelEl);

    const actionEl = triggerEl.querySelector(".wuas-dars-row-action");
    const originalActionHtml = actionEl ? actionEl.innerHTML : undefined;
    if (actionEl) {
        actionEl.innerHTML = renderInlineCollapseIconSvg();
    }

    triggerEl.setAttribute("aria-expanded", "true");
    triggerEl.classList.add("is-active");
    itemEl.classList.add("wuas-dars-num-item--playing");

    activeInlineVideoState = {
        type: "dars-inline",
        cardEl: itemEl,
        triggerEl,
        panelEl,
        actionEl,
        originalActionHtml,
        playingClass: "wuas-dars-num-item--playing"
    };

    if (classId) {
        void trackMediaOpen({ itemType: "dars_class", itemId: classId, bookId: folderId });
    }
    return true;
}

function mountInlineYouTubePlayer({ cardEl, mediaEl, triggerEl, ytId, youtubeUrl, title, itemId, variant = "videos" }) {
    if (!cardEl || !mediaEl || !ytId) return false;
    if (activeInlineVideoState && activeInlineVideoState.cardEl === cardEl) {
        return true;
    }

    stopActiveInlineVideo();

    const safeYtId = encodeURIComponent(String(ytId).trim());
    const embedSrc = `https://www.youtube-nocookie.com/embed/${safeYtId}?autoplay=1&rel=0&modestbranding=1`;
    const safeUrl = sanitizeHttpsUrl(youtubeUrl) || `https://www.youtube.com/watch?v=${safeYtId}`;
    const originalThumbHtml = mediaEl.innerHTML;
    const playingClass = variant === "updates" ? "wuas-updates-video-card--playing" : "wuas-video-card--playing";

    const slot = document.createElement("div");
    slot.className = "wuas-inline-yt-wrap";

    const iframe = document.createElement("iframe");
    iframe.className = "wuas-inline-yt-iframe";
    iframe.src = embedSrc;
    iframe.title = title || "YouTube Video Player";
    iframe.setAttribute("frameborder", "0");
    iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen");
    iframe.setAttribute("allowfullscreen", "");
    iframe.allowFullscreen = true;
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    slot.appendChild(iframe);

    mediaEl.innerHTML = "";
    mediaEl.appendChild(slot);
    mediaEl.classList.add("is-inline-playing");

    const controlsEl = document.createElement("div");
    controlsEl.className = variant === "updates" ? "wuas-inline-yt-controls wuas-inline-yt-controls--dark" : "wuas-inline-yt-controls";
    controlsEl.innerHTML = `
        <a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-inline-yt-fallback-link">Open on YouTube ↗</a>
        <button type="button" class="wuas-inline-yt-close-btn" aria-label="Close video player">Close ✕</button>
    `;
    controlsEl.querySelector(".wuas-inline-yt-close-btn")?.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        stopActiveInlineVideo();
    });

    if (mediaEl.parentNode) {
        mediaEl.parentNode.insertBefore(controlsEl, mediaEl.nextSibling);
    }
    cardEl.querySelectorAll("[data-inline-play]").forEach(el => {
        el.setAttribute("aria-expanded", "true");
    });
    cardEl.classList.add(playingClass);

    activeInlineVideoState = { cardEl, thumbEl: mediaEl, triggerEl, originalThumbHtml, playingClass, controlsEl };
    if (itemId) void trackMediaOpen({ itemType: "video", itemId });
    return true;
}

function findDarsFolderByIdOrSlug(folders, key) {
    if (!key) return null;
    const clean = String(key).trim();
    return folders.find(f => f.id === clean || f.slug === clean) || null;
}

function renderDarsesLibrary(container) {
    const folders = sortDarsFolders(
        Array.isArray(darsState.folders)
            ? darsState.folders.filter(f => f && f.status === "published")
            : []
    );
    const classes = sortDarsClasses(
        Array.isArray(darsState.classes)
            ? darsState.classes.filter(c => c && c.status === "published")
            : []
    );

    const activeFolder = selectedDarsFolderId
        ? findDarsFolderByIdOrSlug(folders, selectedDarsFolderId)
        : null;

    if (selectedDarsFolderId && activeFolder) {
        // ─── LEVEL 2: Ordered Numbered Class List & Telegram/External Links Inside Dars Cover ───
        const allFolderClasses = sortDarsClasses(
            classes.filter(c => c.categoryId === activeFolder.id)
        );
        const total = allFolderClasses.length;
        const accent = /^#[0-9a-f]{3,8}$/i.test(activeFolder.accentColor || "") ? activeFolder.accentColor : "#0B6E8A";
        const hasHeroCover = Boolean(activeFolder.coverUrl && typeof activeFolder.coverUrl === "string" && activeFolder.coverUrl.trim());

        let html = `
            <div class="wuas-dars-level2-head">
                <button type="button" class="wuas-dars-back-btn" id="wuas-dars-back-folders">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>
                    <span>Darses</span>
                </button>
                <div class="wuas-dars-folder-hero">
                    <div class="wuas-dars-hero-cover-wrap"${hasHeroCover ? "" : ` style="background:${escapeHtml(accent)}"`}>
                        ${hasHeroCover
                            ? `<img src="${escapeHtml(activeFolder.coverUrl)}" alt="${escapeHtml(activeFolder.title)}" class="wuas-dars-folder-cover" referrerpolicy="no-referrer">
                               <span class="wuas-dars-folder-fallback hidden" data-dars-folder-fallback style="background:${escapeHtml(accent)}">${renderDarsFolderIconSvg()}</span>`
                            : renderDarsFolderIconSvg()}
                    </div>
                    <div class="min-w-0 flex-1">
                        <h1 class="wuas-dars-hero-title">${escapeHtml(activeFolder.title)}</h1>
                        ${activeFolder.description ? `<p class="wuas-dars-hero-desc">${escapeHtml(activeFolder.description)}</p>` : ""}
                        <p class="wuas-dars-hero-count tabular-nums">${total} ${total === 1 ? "Part" : "Parts"}</p>
                    </div>
                </div>
            </div>`;

        if (darsState.loading && total === 0) {
            html += buildDarsSkeletonCards();
            container.innerHTML = html;
            container.querySelector("#wuas-dars-back-folders")?.addEventListener("click", () => {
                stopActiveInlineVideo();
                selectedDarsFolderId = "";
                darsState.classSearch = "";
                darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
                try { history.pushState(null, "", "#darses"); } catch (_) {}
                renderDarsesLibrary(container);
            });
            return;
        }

        if (total === 0) {
            if (darsState.error) {
                const isPermDenied = darsState.error?.code === "permission-denied" || /permission/i.test(String(darsState.error?.message || ""));
                html += `
                <div class="wuas-darses-base">
                    <div class="wuas-darses-base-icon" aria-hidden="true">${renderDarsFolderIconSvg()}</div>
                    <h2 class="wuas-darses-base-title">Unable to load classes</h2>
                    <p class="wuas-darses-base-body">${isPermDenied ? "Public read access to Dars classes is currently blocked by Firestore rules." : `Could not load classes for ${escapeHtml(activeFolder.title)}. Please try again.`}</p>
                    <div class="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                        <button type="button" id="wuas-dars-retry-btn" class="wuas-empty-btn wuas-empty-btn--primary">Retry</button>
                    </div>
                </div>`;
            } else {
                html += `
                <div class="wuas-darses-base">
                    <div class="wuas-darses-base-icon" aria-hidden="true">${renderDarsFolderIconSvg()}</div>
                    <h2 class="wuas-darses-base-title">No classes added yet</h2>
                    <p class="wuas-darses-base-body">Classes and links for ${escapeHtml(activeFolder.title)} will appear here once published.</p>
                </div>`;
            }
            container.innerHTML = html;
            attachDarsThumbnailFallbacks(container);
            container.querySelector("#wuas-dars-retry-btn")?.addEventListener("click", () => {
                darsState.loaded = false;
                darsState.error = null;
                loadAndRenderDarses(container);
            });
            container.querySelector("#wuas-dars-back-folders")?.addEventListener("click", () => {
                selectedDarsFolderId = "";
                darsState.classSearch = "";
                darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
                try { history.pushState(null, "", "#darses"); } catch (_) {}
                renderDarsesLibrary(container);
            });
            return;
        }

        if (total > 3) {
            html += `
            <div class="wuas-dars-controls">
                <div class="wuas-dars-search-wrap">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
                    <input type="search" id="wuas-dars-class-search" class="wuas-dars-search-input" placeholder="Search classes..." value="${escapeHtml(darsState.classSearch)}" aria-label="Search classes in this series">
                </div>
            </div>`;
        }

        html += `<ol id="wuas-dars-class-rows" class="wuas-dars-number-list"></ol>`;
        html += `<div id="wuas-dars-class-more-wrap" class="wuas-load-more-wrap"></div>`;

        container.innerHTML = html;
        attachDarsThumbnailFallbacks(container);

        const rowsEl = container.querySelector("#wuas-dars-class-rows");
        const moreWrap = container.querySelector("#wuas-dars-class-more-wrap");
        const classSearchInput = container.querySelector("#wuas-dars-class-search");

        function paintClassRows() {
            stopActiveInlineVideo();
            const q = (darsState.classSearch || "").trim().toLowerCase();
            const filtered = allFolderClasses.filter(cls => {
                if (!q) return true;
                return `${cls.title} ${cls.description || ""}`.toLowerCase().includes(q);
            });
            const visible = filtered.slice(0, darsState.visibleClassCount);

            if (filtered.length === 0) {
                rowsEl.innerHTML = `<li class="wuas-empty-inline">No matching classes found.</li>`;
                moreWrap.innerHTML = "";
                return;
            }

            rowsEl.innerHTML = visible.map((cls, idx) => {
                const openUrl = getDarsExternalPlayUrl(cls) || sanitizeHttpsUrl(cls.url || "");
                const audioUrl = sanitizeHttpsUrl(cls.audioUrl || "") || (isAudioMediaUrl(openUrl) ? openUrl : "");
                const ytParsed = parseYouTubeUrl(openUrl);
                const isYT = ytParsed.valid;
                const isAudio = !isYT && Boolean(audioUrl);
                const isTG = !isYT && !isAudio && (cls.linkType === "telegram" || isTelegramUrl(openUrl));
                const sourceLabel = isYT
                    ? (ytParsed.kind === "playlist" ? "YouTube Playlist" : "YouTube")
                    : (isAudio ? "Audio" : (isTG ? "Telegram" : "Open Link"));
                const sourceMod = isYT ? "yt" : (isAudio ? "audio" : (isTG ? "tg" : "link"));
                const classNum = cls.sortOrderSet && Number(cls.order) > 0 ? Number(cls.order) : (idx + 1);

                return `
                <li class="wuas-dars-num-item" data-dars-item-id="${escapeHtml(cls.id)}">
                    <button type="button" class="wuas-dars-row" data-dars-play-id="${escapeHtml(cls.id)}" data-dars-play-url="${escapeHtml(openUrl)}" data-dars-play-audio="${escapeHtml(audioUrl)}" data-dars-play-title="${escapeHtml(cls.title)}" data-dars-play-num="${escapeHtml(String(classNum))}" aria-expanded="false" aria-label="${classNum}. ${escapeHtml(cls.title)} — ${escapeHtml(sourceLabel)}">
                        <span class="wuas-dars-row-num tabular-nums" aria-hidden="true">${classNum}</span>
                        <div class="wuas-dars-row-content">
                            <h3 class="wuas-dars-row-title">${escapeHtml(cls.title)}</h3>
                            ${cls.description ? `<p class="wuas-dars-row-desc">${escapeHtml(cls.description)}</p>` : ""}
                            <span class="wuas-dars-row-type wuas-dars-row-type--${sourceMod}">${escapeHtml(sourceLabel)}</span>
                        </div>
                        <span class="wuas-dars-row-action wuas-dars-row-action--${sourceMod}" aria-hidden="true">${(isYT || isAudio) ? renderPlayCircleIconSvg() : (isTG ? renderDarsTelegramSvg() : renderExternalArrowSvg())}</span>
                    </button>
                </li>`;
            }).join("");

            rowsEl.querySelectorAll("[data-dars-play-id]").forEach(btn => {
                btn.addEventListener("click", () => {
                    const itemEl = btn.closest(".wuas-dars-num-item");
                    const classId = btn.dataset.darsPlayId || "";
                    const url = btn.dataset.darsPlayUrl || "";
                    const audioUrl = btn.dataset.darsPlayAudio || "";
                    const title = btn.dataset.darsPlayTitle || "Dars Class";
                    const partNum = btn.dataset.darsPlayNum || "";
                    mountInlineDarsPlayer({
                        itemEl,
                        triggerEl: btn,
                        url,
                        audioUrl,
                        title,
                        classId,
                        folderId: activeFolder.id,
                        partNum
                    });
                });
            });

            if (filtered.length > visible.length) {
                const remaining = filtered.length - visible.length;
                moreWrap.innerHTML = `<button type="button" class="wuas-load-more-btn" id="wuas-dars-load-more">Show more (${remaining})</button>`;
                moreWrap.querySelector("#wuas-dars-load-more")?.addEventListener("click", () => {
                    darsState.visibleClassCount += DARS_CLASSES_PAGE_SIZE;
                    paintClassRows();
                });
            } else {
                moreWrap.innerHTML = "";
            }
        }

        paintClassRows();

        if (classSearchInput) {
            classSearchInput.addEventListener("input", () => {
                darsState.classSearch = classSearchInput.value;
                darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
                paintClassRows();
            });
        }

        container.querySelector("#wuas-dars-back-folders")?.addEventListener("click", () => {
            stopActiveInlineVideo();
            selectedDarsFolderId = "";
            darsState.classSearch = "";
            darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
            try { history.pushState(null, "", "#darses"); } catch (_) {}
            renderDarsesLibrary(container);
            const feedEl = document.getElementById("feed-container");
            if (feedEl) feedEl.scrollIntoView({ behavior: "smooth", block: "start" });
        });
        return;
    }

    // ─── LEVEL 1: Clean Centered Header + English Filter Pills + Rounded-Square Cover Frames ───
    let html = `
    <div class="wuas-section-header wuas-section-header--centered">
        <h1 class="wuas-section-title">Darses</h1>
    </div>`;

    if (darsState.loading && folders.length === 0) {
        html += `<div class="wuas-dars-cover-grid" aria-busy="true" aria-label="Loading Darses">
            ${[0, 1, 2, 3].map(() => `
                <div class="wuas-dars-frame-skeleton">
                    <div class="wuas-dars-skel-box wuas-dars-frame-skel-img"></div>
                    <div class="wuas-dars-skel-box wuas-dars-frame-skel-title"></div>
                </div>`).join("")}
        </div>`;
        container.innerHTML = html;
        return;
    }

    if (folders.length === 0) {
        html += `
        <div class="wuas-darses-base">
            <div class="wuas-darses-base-icon" aria-hidden="true">${renderDarsFolderIconSvg()}</div>
            <h2 class="wuas-darses-base-title">No Dars series published yet</h2>
            <p class="wuas-darses-base-body">New Dars categories and classes will appear here once published.</p>
        </div>`;
        container.innerHTML = html;
        return;
    }

    html += `
    <div class="wuas-dars-controls">
        <div class="wuas-cat-chips" role="tablist" aria-label="Filter Dars categories">
            <button type="button" class="wuas-cat-chip${darsState.activeChip === "__ALL__" ? " is-active" : ""}" data-dars-chip="__ALL__" role="tab" aria-selected="${darsState.activeChip === "__ALL__" ? "true" : "false"}">All</button>
            ${folders.map(f => `<button type="button" class="wuas-cat-chip${darsState.activeChip === f.id ? " is-active" : ""}" data-dars-chip="${escapeHtml(f.id)}" role="tab" aria-selected="${darsState.activeChip === f.id ? "true" : "false"}">${escapeHtml(f.title)}</button>`).join("")}
        </div>
    </div>
    <div id="wuas-dars-cover-grid" class="wuas-dars-cover-grid"></div>`;

    container.innerHTML = html;

    const gridEl = container.querySelector("#wuas-dars-cover-grid");

    function paintFolderGrid() {
        const filtered = folders.filter(f => darsState.activeChip === "__ALL__" || f.id === darsState.activeChip);

        if (filtered.length === 0) {
            gridEl.innerHTML = `
            <div class="wuas-empty-state" style="grid-column:1 / -1;">
                <h2 class="wuas-empty-title">No matching Dars series</h2>
                <p class="wuas-empty-body">Try selecting another category filter above.</p>
            </div>`;
            return;
        }

        gridEl.innerHTML = filtered.map(folder => {
            const accent = /^#[0-9a-f]{3,8}$/i.test(folder.accentColor || "") ? folder.accentColor : "#0B6E8A";
            const hasCover = Boolean(folder.coverUrl && typeof folder.coverUrl === "string" && folder.coverUrl.trim());
            return `
            <button type="button" class="wuas-dars-frame-card" data-open-dars-folder="${escapeHtml(folder.slug || folder.id)}" aria-label="${escapeHtml(folder.title)}">
                <div class="wuas-dars-frame-media"${hasCover ? "" : ` style="background:linear-gradient(145deg, ${escapeHtml(accent)}, #0F172A)"`}>
                    ${hasCover
                        ? `<img src="${escapeHtml(folder.coverUrl)}" alt="${escapeHtml(folder.title)}" class="wuas-dars-folder-cover" loading="lazy" decoding="async" referrerpolicy="no-referrer">
                           <span class="wuas-dars-folder-fallback hidden" data-dars-folder-fallback style="background:linear-gradient(145deg, ${escapeHtml(accent)}, #0F172A)">${renderDarsFolderIconSvg()}</span>`
                        : renderDarsFolderIconSvg()}
                </div>
                <h2 class="wuas-dars-frame-title">${escapeHtml(folder.title)}</h2>
            </button>`;
        }).join("");

        attachDarsThumbnailFallbacks(gridEl);
        gridEl.querySelectorAll("[data-open-dars-folder]").forEach(btn => {
            btn.addEventListener("click", () => {
                selectedDarsFolderId = btn.dataset.openDarsFolder;
                darsState.classSearch = "";
                darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
                try { history.pushState(null, "", `#darses/${encodeURIComponent(selectedDarsFolderId)}`); } catch (_) {}
                renderDarsesLibrary(container);
                const feedEl = document.getElementById("feed-container");
                if (feedEl) feedEl.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        });
    }

    paintFolderGrid();

    container.querySelectorAll("[data-dars-chip]").forEach(chip => {
        chip.addEventListener("click", () => {
            darsState.activeChip = chip.dataset.darsChip;
            container.querySelectorAll("[data-dars-chip]").forEach(c => {
                const active = c === chip;
                c.classList.toggle("is-active", active);
                c.setAttribute("aria-selected", active ? "true" : "false");
            });
            paintFolderGrid();
        });
    });
}

function loadAndRenderDarses(container) {
    renderDarsesLibrary(container);
    if (darsState.loading) return;
    darsState.loading = true;
    fetchDarsData({ forceRefresh: !darsState.loaded })
        .then(result => {
            darsState.folders = result.folders || [];
            darsState.classes = result.classes || [];
            darsState.loaded = true;
            darsState.loading = false;
            darsState.error = result.error || null;
            if (currentCategory === "DARSES" && document.body.contains(container)) {
                renderDarsesLibrary(container);
            }
        })
        .catch(err => {
            console.warn("[Darses] Load failed:", err);
            darsState.loaded = true;
            darsState.loading = false;
            darsState.error = err;
            if (currentCategory === "DARSES" && document.body.contains(container)) {
                renderDarsesLibrary(container);
            }
        });
}

function renderVideosLibrary(container) {
    const allItems = sortVideoItems(
        Array.isArray(videosState.items)
            ? videosState.items.filter(v => v && v.status === "published")
            : []
    );

    let html = `
    <div class="wuas-section-header wuas-section-header--centered">
        <h1 class="wuas-section-title">Videos</h1>
    </div>`;

    if (videosState.loading && allItems.length === 0) {
        html += buildVideosSkeletonGrid();
        container.innerHTML = html;
        return;
    }

    if (allItems.length === 0) {
        if (videosState.error) {
            const isPermDenied = videosState.error?.code === "permission-denied" || /permission/i.test(String(videosState.error?.message || ""));
            html += `
            <div class="wuas-empty-state">
                <h2 class="wuas-empty-title">Unable to load videos</h2>
                <p class="wuas-empty-body">${isPermDenied ? "Public read access to videos is currently blocked by Firestore rules." : "Could not load videos right now. Please try again."}</p>
                <div class="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                    <button type="button" id="wuas-videos-retry-btn" class="wuas-empty-btn wuas-empty-btn--primary">Retry</button>
                    <button type="button" data-empty-nav="ARTICLES_ALL" class="wuas-empty-btn">Browse Articles</button>
                </div>
            </div>`;
        } else {
            html += `
            <div class="wuas-empty-state">
                <h2 class="wuas-empty-title">No videos published yet</h2>
                <p class="wuas-empty-body">Published lectures and video lessons will appear here.</p>
                <div class="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                    <button type="button" data-empty-nav="ARTICLES_ALL" class="wuas-empty-btn wuas-empty-btn--primary">Browse Articles</button>
                    <button type="button" data-empty-nav="DARSES" class="wuas-empty-btn">View Darses</button>
                </div>
            </div>`;
        }
        container.innerHTML = html;
        container.querySelector("#wuas-videos-retry-btn")?.addEventListener("click", () => {
            videosState.loaded = false;
            videosState.error = null;
            loadAndRenderVideos(container);
        });
        container.querySelectorAll("[data-empty-nav]").forEach(btn => btn.addEventListener("click", () => switchToCategory(btn.dataset.emptyNav)));
        return;
    }

    const topicSet = new Set();
    allItems.forEach(item => {
        const rawTopic = String(item.channel || "").trim();
        if (rawTopic) topicSet.add(rawTopic);
    });
    const topics = Array.from(topicSet);
    if (videosState.activeChip !== "__ALL__" && !topicSet.has(videosState.activeChip)) {
        videosState.activeChip = "__ALL__";
    }

    const filteredItems = allItems.filter(v => {
        if (videosState.activeChip === "__ALL__") return true;
        return String(v.channel || "").trim() === videosState.activeChip;
    });
    const visible = filteredItems.slice(0, videosState.visibleCount);

    html += `
    <div class="wuas-dars-controls">
        <div class="wuas-cat-chips" role="tablist" aria-label="Filter videos by topic">
            <button type="button" class="wuas-cat-chip${videosState.activeChip === "__ALL__" ? " is-active" : ""}" data-video-chip="__ALL__" role="tab" aria-selected="${videosState.activeChip === "__ALL__" ? "true" : "false"}">All</button>
            ${topics.map(t => `<button type="button" class="wuas-cat-chip${videosState.activeChip === t ? " is-active" : ""}" data-video-chip="${escapeHtml(t)}" role="tab" aria-selected="${videosState.activeChip === t ? "true" : "false"}">${escapeHtml(formatDisplayPillLabel(t))}</button>`).join("")}
        </div>
    </div>`;

    if (filteredItems.length === 0) {
        html += `<div class="wuas-empty-inline">No videos found in this category.</div>`;
    } else {
        html += `<div class="wuas-videos-grid">`;
        visible.forEach(item => {
            const parsedYt = parseYouTubeUrl(item.url || "");
            const ytId = item.videoId || (parsedYt.valid ? parsedYt.videoId : "") || extractDarsYouTubeId(item.url || "");
            const youtubeUrl = sanitizeHttpsUrl(parsedYt.valid ? parsedYt.canonicalUrl : (item.url || "")) || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : "#");
            const thumbUrl = resolveBestYouTubeVideoThumb(item.thumbnailUrl, ytId);
            const topicLabel = item.channel ? formatDisplayPillLabel(item.channel) : "";
            html += `
            <article class="wuas-video-card" data-video-card data-video-id="${escapeHtml(item.id)}" data-yt-id="${escapeHtml(ytId)}" data-video-url="${escapeHtml(youtubeUrl)}" data-video-title="${escapeHtml(item.title)}">
                <div class="wuas-video-thumb" data-inline-media>
                    <a href="${escapeHtml(youtubeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-video-thumb-trigger" data-inline-play aria-label="Play ${escapeHtml(item.title)}" aria-expanded="false">
                        ${thumbUrl
                            ? `<img src="${escapeHtml(thumbUrl)}" data-yt-id="${escapeHtml(ytId)}" alt="${escapeHtml(item.title)}" class="wuas-video-img" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
                            : `<div class="wuas-video-fallback" aria-hidden="true"></div>`}
                        <div class="wuas-video-fallback hidden" data-video-fallback aria-hidden="true"></div>
                        <span class="wuas-video-scrim" aria-hidden="true"></span>
                        <span class="wuas-video-source-badge" aria-hidden="true">
                            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31.6 31.6 0 0 0 0 12a31.6 31.6 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31.6 31.6 0 0 0 24 12a31.6 31.6 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z"/></svg>
                            <span>YouTube</span>
                        </span>
                        <span class="wuas-video-play" aria-hidden="true">${renderPlayCircleIconSvg()}</span>
                        ${item.duration ? `<span class="wuas-video-duration tabular-nums">${escapeHtml(item.duration)}</span>` : ""}
                    </a>
                </div>
                <div class="wuas-video-meta">
                    <div class="wuas-video-meta-text">
                        <h2 class="wuas-video-title">
                            <a href="${escapeHtml(youtubeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-video-title-link" data-inline-play>${escapeHtml(item.title)}</a>
                        </h2>
                        ${topicLabel ? `<p class="wuas-video-channel">${escapeHtml(topicLabel)}</p>` : ""}
                    </div>
                    <a href="${escapeHtml(youtubeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-video-ext-icon" aria-label="Open ${escapeHtml(item.title)} on YouTube" title="Open on YouTube">${renderExternalArrowSvg()}</a>
                </div>
            </article>`;
        });
        html += `</div>`;
    }

    if (filteredItems.length > visible.length) {
        const remaining = filteredItems.length - visible.length;
        html += `
        <div class="wuas-load-more-wrap">
            <button type="button" class="wuas-load-more-btn" id="wuas-videos-load-more">Show more (${remaining})</button>
        </div>`;
    }

    stopActiveInlineVideo();
    container.innerHTML = html;
    attachVideoThumbnailFallbacks(container);

    container.querySelectorAll("[data-video-chip]").forEach(chip => {
        chip.addEventListener("click", () => {
            videosState.activeChip = chip.dataset.videoChip;
            videosState.visibleCount = VIDEOS_PAGE_SIZE;
            renderVideosLibrary(container);
        });
    });

    container.querySelectorAll("[data-video-card]").forEach(cardEl => {
        const mediaEl = cardEl.querySelector("[data-inline-media]");
        const ytId = cardEl.dataset.ytId || "";
        const youtubeUrl = cardEl.dataset.videoUrl || "";
        const title = cardEl.dataset.videoTitle || "Video";
        const itemId = cardEl.dataset.videoId || "";
        cardEl.addEventListener("click", (e) => {
            const trigger = e.target.closest("[data-inline-play]");
            if (!trigger || !cardEl.contains(trigger)) return;
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !ytId) return;
            e.preventDefault();
            mountInlineYouTubePlayer({
                cardEl,
                mediaEl,
                triggerEl: trigger,
                ytId,
                youtubeUrl,
                title,
                itemId,
                variant: "videos"
            });
        });
    });

    container.querySelector("#wuas-videos-load-more")?.addEventListener("click", () => {
        videosState.visibleCount += VIDEOS_PAGE_SIZE;
        renderVideosLibrary(container);
    });
}

function loadAndRenderVideos(container) {
    renderVideosLibrary(container);
    if (videosState.loading) return;
    videosState.loading = true;
    fetchVideos({ forceRefresh: !videosState.loaded })
        .then(items => {
            videosState.items = sortVideoItems(items || []);
            videosState.loaded = true;
            videosState.loading = false;
            videosState.error = null;
            if (currentCategory === "VIDEOS" && document.body.contains(container)) {
                renderVideosLibrary(container);
            }
        })
        .catch(err => {
            console.warn("[Videos] Load failed:", err);
            videosState.loaded = true;
            videosState.loading = false;
            videosState.error = err;
            if (currentCategory === "VIDEOS" && document.body.contains(container)) {
                renderVideosLibrary(container);
            }
        });
}

function buildFeaturedTopicArticleCard(art, _savedSet) {
    const cleanTitle = stripMarkdown(art.title || "").trim() || "Untitled";
    const storyUrl = getStoryUrl(art) || "#";
    const catName = art.category ? categoryLabel(normalizeCategoryName(art.category)) : "";
    const authorName = String(art.author || "").trim();
    const excerptText = stripMarkdown(art.excerpt || "").trim();
    const thumbMarkup = buildCardImageMarkup(art, "wuas-topic-feat-img", cleanTitle, 800, 450, true, "/article-placeholder.svg");

    return `
    <article class="wuas-topic-featured-card" data-id="${escapeHtml(art.id)}">
        <a href="${escapeHtml(storyUrl)}" class="wuas-topic-featured-link">
            <div class="wuas-topic-featured-media nuqtha-img-slot">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${thumbMarkup}
            </div>
            <div class="wuas-topic-featured-body">
                <div class="flex items-center gap-2 flex-wrap">
                    ${catName ? `<span class="wuas-mag-cat">${escapeHtml(catName)}</span>` : ""}
                    ${buildAdminStatusBadgeHtml(art)}
                </div>
                <h3 class="wuas-topic-featured-title">${escapeHtml(cleanTitle)}</h3>
                ${excerptText ? `<p class="wuas-topic-featured-excerpt">${escapeHtml(excerptText)}</p>` : ""}
                ${authorName ? `<p class="wuas-mag-author">${escapeHtml(authorName)}</p>` : ""}
            </div>
        </a>
    </article>`;
}

function buildMagazineArticleRow(art, _savedSet) {
    const cleanTitle = stripMarkdown(art.title || "").trim() || "Untitled";
    const storyUrl = getStoryUrl(art) || "#";
    const catName = art.category ? categoryLabel(normalizeCategoryName(art.category)) : "";
    const authorName = String(art.author || "").trim();
    const thumbMarkup = buildCardImageMarkup(art, "wuas-mag-img", cleanTitle, 400, 300, false, "/article-placeholder.svg");

    return `
    <article class="wuas-mag-row" data-id="${escapeHtml(art.id)}">
        <a href="${escapeHtml(storyUrl)}" class="wuas-mag-link">
            <div class="wuas-mag-body">
                <div class="flex items-center gap-2 flex-wrap">
                    ${catName ? `<span class="wuas-mag-cat">${escapeHtml(catName)}</span>` : ""}
                    ${buildAdminStatusBadgeHtml(art)}
                </div>
                <h3 class="wuas-mag-title">${escapeHtml(cleanTitle)}</h3>
                ${authorName ? `<p class="wuas-mag-author">${escapeHtml(authorName)}</p>` : ""}
            </div>
            <div class="wuas-mag-thumb nuqtha-img-slot">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${thumbMarkup}
            </div>
        </a>
    </article>`;
}

function buildTopicGroupSection(topicKey, topicTitle, topicItems, savedSet, expanded) {
    if (!topicItems.length) return "";
    // Featured article: explicit featuredInTopic flag first, otherwise automatic fallback to first item
    const featuredIdx = topicItems.findIndex(item => item.featuredInTopic === true);
    const ordered = featuredIdx > 0
        ? [topicItems[featuredIdx], ...topicItems.slice(0, featuredIdx), ...topicItems.slice(featuredIdx + 1)]
        : [...topicItems];

    const initialLimit = 4;
    const visible = expanded ? ordered : ordered.slice(0, initialLimit);
    const featured = visible[0];
    const rest = visible.slice(1);
    const remaining = ordered.length - initialLimit;

    return `
    <section class="wuas-topic-group" data-topic-group="${escapeHtml(topicKey)}">
        <div class="wuas-topic-group-head">
            <h2 class="wuas-topic-group-title">${escapeHtml(topicTitle)}</h2>
        </div>
        ${buildFeaturedTopicArticleCard(featured, savedSet)}
        ${rest.length > 0 ? `<div class="wuas-mag-list">${rest.map(art => buildMagazineArticleRow(art, savedSet)).join("")}</div>` : ""}
        ${ordered.length > initialLimit
            ? `<div class="wuas-topic-more-wrap">
                   <button type="button" class="wuas-load-more-btn" data-toggle-topic="${escapeHtml(topicKey)}">${expanded ? "Show less" : `Show more (${remaining})`}</button>
               </div>`
            : ""}
    </section>`;
}

function renderWuasSectionFeed(container, kind) {
    if (kind === "DARSES") {
        loadAndRenderDarses(container);
        return;
    }
    if (kind === "VIDEOS") {
        loadAndRenderVideos(container);
        return;
    }

    const items = getWuasSectionItems("ARTICLES_ALL", allArticles);

    let html = `
    <div class="wuas-section-header wuas-section-header--centered">
        <h1 class="wuas-section-title">Articles</h1>
    </div>`;

    if (items.length === 0) {
        html += `
        <div class="wuas-empty-state">
            <h2 class="wuas-empty-title">No articles published yet</h2>
            <p class="wuas-empty-body">Published articles will appear here.</p>
            <div class="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                <button type="button" data-empty-nav="BOOKS" class="wuas-empty-btn wuas-empty-btn--primary">Books</button>
                <button type="button" data-empty-nav="DARSES" class="wuas-empty-btn">Darses</button>
            </div>
        </div>`;
        container.innerHTML = html;
        container.querySelectorAll("[data-empty-nav]").forEach(btn => btn.addEventListener("click", () => switchToCategory(btn.dataset.emptyNav)));
        return;
    }

    const catSet = new Map();
    items.forEach(item => {
        const rawCat = String(item.category || "").trim();
        if (!rawCat) return;
        const norm = normalizeCategoryName(rawCat);
        const key = slugifyCategory(norm) || norm.toLowerCase();
        if (key && !catSet.has(key)) {
            catSet.set(key, { key, raw: norm, label: categoryLabel(norm) });
        }
    });
    const categories = Array.from(catSet.values());

    if (articlesUiState.activeChip !== "__ALL__" && !catSet.has(articlesUiState.activeChip)) {
        articlesUiState.activeChip = "__ALL__";
    }

    html += `
    <div class="wuas-dars-controls">
        <div class="wuas-dars-search-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input type="search" id="wuas-articles-search" class="wuas-dars-search-input" placeholder="Search articles..." value="${escapeHtml(articlesUiState.search)}" aria-label="Search articles">
        </div>
        ${categories.length > 0
            ? `<div class="wuas-cat-chips" role="tablist" aria-label="Article categories">
                   <button type="button" class="wuas-cat-chip${articlesUiState.activeChip === "__ALL__" ? " is-active" : ""}" data-art-chip="__ALL__" role="tab" aria-selected="${articlesUiState.activeChip === "__ALL__" ? "true" : "false"}">All</button>
                   ${categories.map(cat => `<button type="button" class="wuas-cat-chip${articlesUiState.activeChip === cat.key ? " is-active" : ""}" data-art-chip="${escapeHtml(cat.key)}" role="tab" aria-selected="${articlesUiState.activeChip === cat.key ? "true" : "false"}">${escapeHtml(cat.label)}</button>`).join("")}
               </div>`
            : ""}
    </div>
    <div id="wuas-articles-list" class="wuas-topic-groups-wrap"></div>`;

    container.innerHTML = html;

    const listEl = container.querySelector("#wuas-articles-list");
    const searchInput = container.querySelector("#wuas-articles-search");

    function bindArticleListEvents() {
        listEl.querySelectorAll("[data-toggle-topic]").forEach(btn => {
            btn.addEventListener("click", () => {
                const key = btn.dataset.toggleTopic;
                if (articlesUiState.expandedTopics.has(key)) {
                    articlesUiState.expandedTopics.delete(key);
                } else {
                    articlesUiState.expandedTopics.add(key);
                }
                paintArticles();
            });
        });
    }

    function paintArticles() {
        const savedSet = new Set(readSavedArticleIds());
        const q = (articlesUiState.search || "").trim().toLowerCase();
        const filtered = items.filter(it => {
            const norm = normalizeCategoryName(it.category || "");
            const catKey = slugifyCategory(norm) || norm.toLowerCase();
            if (articlesUiState.activeChip !== "__ALL__" && catKey !== articlesUiState.activeChip) {
                return false;
            }
            if (!q) return true;
            return `${it.title || ""} ${it.author || ""} ${it.category || ""} ${it.excerpt || ""}`.toLowerCase().includes(q);
        });

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="wuas-empty-inline">No articles found in this category.</div>`;
            return;
        }

        if (articlesUiState.activeChip === "__ALL__" && !q) {
            const groups = new Map();
            filtered.forEach(art => {
                const norm = normalizeCategoryName(art.category || "Articles");
                const key = slugifyCategory(norm) || norm.toLowerCase() || "articles";
                const label = categoryLabel(norm) || "Articles";
                if (!groups.has(key)) {
                    groups.set(key, { key, label, items: [] });
                }
                groups.get(key).items.push(art);
            });
            listEl.innerHTML = Array.from(groups.values())
                .map(group => buildTopicGroupSection(group.key, group.label, group.items, savedSet, articlesUiState.expandedTopics.has(group.key)))
                .join("");
        } else {
            const groupKey = articlesUiState.activeChip === "__ALL__" ? "__search__" : articlesUiState.activeChip;
            const groupLabel = articlesUiState.activeChip === "__ALL__"
                ? "Results"
                : (catSet.get(articlesUiState.activeChip)?.label || categoryLabel(articlesUiState.activeChip));
            listEl.innerHTML = buildTopicGroupSection(groupKey, groupLabel, filtered, savedSet, articlesUiState.expandedTopics.has(groupKey));
        }

        bindArticleListEvents();
        if (typeof scanImages === "function") scanImages(listEl);
    }

    paintArticles();

    if (searchInput) {
        searchInput.addEventListener("input", () => {
            articlesUiState.search = searchInput.value;
            paintArticles();
        });
    }

    container.querySelectorAll("[data-art-chip]").forEach(chip => {
        chip.addEventListener("click", () => {
            articlesUiState.activeChip = chip.dataset.artChip;
            container.querySelectorAll("[data-art-chip]").forEach(c => {
                const active = c === chip;
                c.classList.toggle("is-active", active);
                c.setAttribute("aria-selected", active ? "true" : "false");
            });
            paintArticles();
        });
    });
}

/* ─── HOME FEED: Mobile-Native Layout — ONLY Top Full-Width Hero Carousel + 4 Category Cards ─── */
function renderHomeFeed(container) {
    const bookCovers = getBookCoverItems(allArticles);
    const regularArticles = getWuasStandaloneArticles(allArticles);
    const videoItems = getWuasSectionItems("VIDEOS", allArticles);
    const darsItems = getWuasSectionItems("DARSES", allArticles);

    if (regularArticles.length === 0 && bookCovers.length === 0) {
        allArticles = Array.isArray(allArticles) ? allArticles : [];
    }

    const comparePriority = (a, b) => {
        const pA = (a.priority !== undefined && a.priority !== null && !isNaN(a.priority)) ? a.priority : 10;
        const pB = (b.priority !== undefined && b.priority !== null && !isNaN(b.priority)) ? b.priority : 10;
        if (pA !== pB) return pA - pB;
        return 0;
    };

    const bookChapterIds = getBookChapterIds(allArticles);
    const matchesBookChapter = createBookChapterMatcher(allArticles);
    const isChapterRecord = a => isChapterEntity(a) || bookChapterIds.has(a.id) || matchesBookChapter(a);

    const heroArticles = regularArticles.filter(a => a && !isBookCoverItem(a) && !isBookEntity(a) && !isChapterRecord(a));
    const explicitHero = heroArticles.filter(a => a.placement === "HERO").sort(comparePriority);
    const explicitCarousel = heroArticles.filter(a => a.placement === "CAROUSEL").sort(comparePriority);
    const autoArticles = heroArticles.filter(a => !a.placement || a.placement === "AUTO");

    const heroPool = deduplicateHomeArticles([
        ...explicitHero,
        ...explicitCarousel,
        ...autoArticles,
        ...heroArticles
    ]).filter(article =>
        article &&
        !isBookCoverItem(article) &&
        !isBookEntity(article) &&
        !isChapterRecord(article) &&
        stripMarkdown(article.title || "").trim() &&
        Boolean(getStoryUrl(article))
    );

    const heroSlides = heroPool.slice(0, 8);

    // Preload first hero slide image for crisp LCP
    const lcpTargetArticle = heroSlides.find(a => Boolean(getArticleImageUrl(a, "") || getHomeCardImageUrl(a, ""))) || heroSlides[0];
    if (lcpTargetArticle) {
        const rawLcpUrl = getArticleImageUrl(lcpTargetArticle, "") || getHomeCardImageUrl(lcpTargetArticle, "");
        if (rawLcpUrl) {
            const versionedLcpUrl = appendImageVersionParam(
                rawLcpUrl,
                lcpTargetArticle.updatedAt || lcpTargetArticle.publishedAt || lcpTargetArticle.createdAt || ""
            );
            preloadLcpImage(versionedLcpUrl);
        }
    }

    let html = "";

    // 1. Single Full-Width Rounded Banner Carousel (Articles only, no Books)
    if (heroSlides.length > 0) {
        html += buildWuasHeroCarousel(heroSlides);
    }

    // 2. ONLY 4 Clean App-Shortcut Icons (Articles, Books, Videos, Darses)
    html += buildWuasFeatureBlocks();

    // 3. Light/White Updates section (ONLY 2–3 latest Articles)
    html += `<section id="wuas-home-updates" class="wuas-updates-section wuas-updates-section--light hidden" aria-label="Updates"></section>`;

    // 4. Continuous Dark/Black section below Updates (Videos + Dars folders + 1 physical Book)
    const initialVideos = videosState.loaded && Array.isArray(videosState.items)
        ? sortVideoItems(videosState.items.filter(v => v && v.status === "published")).slice(0, 2).map(v => {
            const parsedYt = parseYouTubeUrl(v.url || "");
            const ytId = v.videoId || (parsedYt.valid ? parsedYt.videoId : "") || extractDarsYouTubeId(v.url || "");
            const youtubeUrl = sanitizeHttpsUrl(parsedYt.valid ? parsedYt.canonicalUrl : (v.url || "")) || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : "");
            return {
                id: v.id || "",
                title: stripMarkdown(v.title || "Untitled Video").trim(),
                youtubeUrl,
                ytId,
                thumbUrl: resolveBestYouTubeVideoThumb(v.thumbnailUrl, ytId),
                duration: v.duration || ""
            };
        }).filter(v => Boolean(v.youtubeUrl))
        : [];
    const initialDarsFolders = darsState.loaded && Array.isArray(darsState.folders)
        ? sortDarsFolders(darsState.folders.filter(f => f && f.status === "published")).slice(0, 2)
        : [];
    const initialDarsClasses = darsState.loaded && Array.isArray(darsState.classes)
        ? darsState.classes.filter(c => c && c.status === "published")
        : [];
    const initialFeaturedBook = pickFeaturedHomeBook(bookCovers);

    let initialDarkBandHtml = "";
    try {
        initialDarkBandHtml = buildHomeDarkBandHtml({
            videos: initialVideos,
            darsFolders: initialDarsFolders,
            darsClasses: initialDarsClasses,
            book: initialFeaturedBook,
            isLoading: !videosState.loaded || !darsState.loaded
        });
    } catch (darkBandErr) {
        console.error("[WUAS ErrorBoundary] Failed to render initial home dark band:", darkBandErr);
    }

    html += `<section id="wuas-home-dark-band" class="wuas-home-dark-band${initialDarkBandHtml ? "" : " hidden"}" aria-label="Videos, Darses, and Featured Book">${initialDarkBandHtml}</section>`;

    container.innerHTML = html;

    // Bind WUAS 4-card navigation
    container.querySelectorAll("[data-wuas-category]").forEach(el => {
        el.addEventListener("click", (e) => {
            e.preventDefault();
            const target = el.dataset.wuasCategory;
            if (target) switchToCategory(target);
        });
    });

    const initialDarkBand = container.querySelector("#wuas-home-dark-band");
    if (initialDarkBand) {
        wireHomeDarkBandInteractions(initialDarkBand);
    }

    void renderHomeUpdatesInto(container);
}


async function renderFooterSocialLinks() {
    const wrap = document.getElementById("wuas-footer-social");
    if (!wrap) return;
    try {
        const links = await fetchSocialLinksSetting();
        const active = SOCIAL_PLATFORMS.filter(p => {
            const entry = links[p.key];
            return entry && entry.enabled && entry.url;
        });
        if (active.length === 0) {
            wrap.innerHTML = "";
            wrap.classList.add("hidden");
            return;
        }
        wrap.innerHTML = active.map(p => {
            const entry = links[p.key];
            const icon = SOCIAL_ICON_SVGS[p.key] || "";
            return `<a class="wuas-social-icon-link" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(p.label)}" title="${escapeHtml(p.label)}">${icon}</a>`;
        }).join("");
        wrap.classList.remove("hidden");
    } catch (_) {
        wrap.classList.add("hidden");
    }
}

function getSafeUpdateThumb(rawUrl = "") {
    const s = String(rawUrl || "").trim();
    if (!s || /^data:/i.test(s)) return "";
    if (/^https:\/\//i.test(s)) return sanitizeHttpsUrl(s);
    if (s.startsWith("/") && !s.startsWith("//")) return s;
    return "";
}

function isDarsUpdateItem(item) {
    if (!item || typeof item !== "object") return false;
    const rawType = String(item.sourceType || item.type || "").trim().toLowerCase();
    if (rawType === "dars" || rawType === "dars_category" || rawType === "dars_class") return true;
    const rawKey = String(item.key || "").trim().toLowerCase();
    if (rawKey.startsWith("dars:") || rawKey.startsWith("dars_class:") || rawKey.startsWith("dars_category:")) return true;
    const rawLink = String(item.link || "").trim().toLowerCase();
    if (rawLink.startsWith("#darses")) return true;
    return false;
}

function isBookUpdateItem(item) {
    if (!item || typeof item !== "object") return false;
    const rawType = String(item.sourceType || item.type || "").trim().toLowerCase();
    if (rawType === "book" || rawType === "books" || rawType === "free" || rawType === "premium") return true;
    const rawKey = String(item.key || "").trim().toLowerCase();
    if (rawKey.startsWith("book:")) return true;
    const rawCat = String(item.categoryLabel || "").trim().toLowerCase();
    if (rawCat === "book" || rawCat === "books" || rawCat === "premium book") return true;
    const rawLink = String(item.link || "").trim().toLowerCase();
    if (rawLink.includes("#books")) return true;
    if (item.sourceId) {
        const matched = allArticles.find(a => a && a.id === item.sourceId);
        if (matched && (isBookEntity(matched) || isBookCoverItem(matched))) return true;
    }
    return false;
}

function pickFeaturedHomeBook(bookCovers = []) {
    const valid = (Array.isArray(bookCovers) ? bookCovers : []).filter(b =>
        b &&
        !b._isFallback &&
        !isDeletedArticleRecord(b) &&
        !isExcludedDummyBookRecord(b) &&
        !isExcludedPublicRecord(b) &&
        canViewerAccessRecord(b, currentAuthSession.isAdmin) &&
        stripMarkdown(b.title || "").trim() &&
        Boolean(getStoryUrl(b))
    );
    if (valid.length === 0) return null;
    const sorted = [...valid].sort((a, b) => {
        const pA = Number.isFinite(Number(a.priority)) ? Number(a.priority) : 10;
        const pB = Number.isFinite(Number(b.priority)) ? Number(b.priority) : 10;
        if (pA !== pB) return pA - pB;
        const dA = parseUpdateTimestampMs(a.publishedAt || a.createdAt || a.updatedAt || a.date || 0) || parseTimestampMillis(a) || 0;
        const dB = parseUpdateTimestampMs(b.publishedAt || b.createdAt || b.updatedAt || b.date || 0) || parseTimestampMillis(b) || 0;
        return dB - dA;
    });
    return sorted[0] || null;
}

function buildHomeDarkBandHtml({ videos = [], darsFolders = [], darsClasses = [], book = null, isLoading = false } = {}) {
    const chevronSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>`;

    // 1. Videos — single full-width vertical column with 2 YouTube cards
    let videosHtml = "";
    if (videos.length > 0) {
        videosHtml = `
        <div class="wuas-home-dark-section">
            <div class="wuas-home-dark-head">
                <h2 class="wuas-home-dark-heading">Videos</h2>
                <button type="button" class="wuas-home-dark-more-btn" id="wuas-home-dark-view-videos">
                    <span>View all</span>${chevronSvg}
                </button>
            </div>
            <div class="wuas-home-dark-videos-stack">
                ${videos.slice(0, 2).map(v => `
                <article class="wuas-updates-video-card wuas-home-dark-video-card" data-update-video-card data-update-video-id="${escapeHtml(v.id)}" data-yt-id="${escapeHtml(v.ytId)}" data-video-url="${escapeHtml(v.youtubeUrl)}" data-video-title="${escapeHtml(v.title)}">
                    <div class="wuas-updates-video-thumb wuas-home-dark-video-thumb" data-inline-media>
                        <a href="${escapeHtml(v.youtubeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-video-thumb-trigger" data-inline-play aria-label="Play ${escapeHtml(v.title)}" aria-expanded="false">
                            ${v.thumbUrl
                                ? `<img src="${escapeHtml(v.thumbUrl)}" data-yt-id="${escapeHtml(v.ytId)}" alt="${escapeHtml(v.title)}" class="wuas-video-img" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
                                : `<div class="wuas-video-fallback" aria-hidden="true"></div>`}
                            <div class="wuas-video-fallback hidden" data-video-fallback aria-hidden="true"></div>
                            <span class="wuas-updates-video-scrim" aria-hidden="true"></span>
                            <span class="wuas-updates-video-play wuas-home-dark-video-play" aria-hidden="true">${renderPlayCircleIconSvg()}</span>
                            ${v.duration ? `<span class="wuas-updates-video-duration tabular-nums">${escapeHtml(v.duration)}</span>` : ""}
                        </a>
                    </div>
                    <h3 class="wuas-updates-video-title wuas-home-dark-video-title">
                        <a href="${escapeHtml(v.youtubeUrl)}" target="_blank" rel="noopener noreferrer" class="wuas-updates-video-title-link" data-inline-play>${escapeHtml(v.title)}</a>
                    </h3>
                </article>`).join("")}
            </div>
        </div>`;
    } else if (isLoading) {
        videosHtml = `
        <div class="wuas-home-dark-section" aria-hidden="true">
            <div class="wuas-home-dark-head">
                <h2 class="wuas-home-dark-heading">Videos</h2>
            </div>
            <div class="wuas-home-dark-videos-stack">
                <div class="wuas-home-dark-skel-video"></div>
                <div class="wuas-home-dark-skel-video"></div>
            </div>
        </div>`;
    }

    // 2. Dars folders — 2 cards directly below the videos
    let darsHtml = "";
    if (darsFolders.length > 0) {
        const publishedClasses = Array.isArray(darsClasses) ? darsClasses.filter(c => c && c.status === "published") : [];
        darsHtml = `
        <div class="wuas-home-dark-section">
            <div class="wuas-home-dark-head">
                <h2 class="wuas-home-dark-heading">Darses</h2>
                <button type="button" class="wuas-home-dark-more-btn" id="wuas-home-dark-view-darses">
                    <span>View all</span>${chevronSvg}
                </button>
            </div>
            <div class="wuas-home-dark-dars-grid">
                ${darsFolders.slice(0, 2).map(folder => {
                    const accent = /^#[0-9a-f]{3,8}$/i.test(folder.accentColor || "") ? folder.accentColor : "#0B6E8A";
                    const hasCover = Boolean(folder.coverUrl && typeof folder.coverUrl === "string" && folder.coverUrl.trim());
                    const count = publishedClasses.filter(c => c.categoryId === folder.id).length;
                    const countLabel = count > 0 ? `${count} ${count === 1 ? "Part" : "Parts"}` : "Series";
                    return `
                    <button type="button" class="wuas-home-dark-dars-card" data-home-open-dars="${escapeHtml(folder.slug || folder.id)}" aria-label="${escapeHtml(folder.title)}">
                        <div class="wuas-home-dark-dars-media"${hasCover ? "" : ` style="background:linear-gradient(145deg, ${escapeHtml(accent)}, #111827)"`}>
                            ${hasCover
                                ? `<img src="${escapeHtml(folder.coverUrl)}" alt="${escapeHtml(folder.title)}" class="wuas-dars-folder-cover" loading="lazy" decoding="async" referrerpolicy="no-referrer">
                                   <span class="wuas-dars-folder-fallback hidden" data-dars-folder-fallback style="background:linear-gradient(145deg, ${escapeHtml(accent)}, #111827)">${renderDarsFolderIconSvg()}</span>`
                                : renderDarsFolderIconSvg()}
                        </div>
                        <div class="wuas-home-dark-dars-body">
                            <h3 class="wuas-home-dark-dars-title">${escapeHtml(folder.title)}</h3>
                            <span class="wuas-home-dark-dars-meta tabular-nums">${escapeHtml(countLabel)}</span>
                        </div>
                    </button>`;
                }).join("")}
            </div>
        </div>`;
    } else if (isLoading) {
        darsHtml = `
        <div class="wuas-home-dark-section" aria-hidden="true">
            <div class="wuas-home-dark-head">
                <h2 class="wuas-home-dark-heading">Darses</h2>
            </div>
            <div class="wuas-home-dark-dars-grid">
                <div class="wuas-home-dark-skel-dars"></div>
                <div class="wuas-home-dark-skel-dars"></div>
            </div>
        </div>`;
    }

    // 3. Single Featured Book — physical 3D book-cover card
    let bookHtml = "";
    if (book) {
        const cleanTitle = stripMarkdown(book.title || "").trim();
        const bookHref = getStoryUrl(book) || "";
        const isPremium = isBookPremium(book);
        const rawPrice = Number(book.price);
        const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : (isPremium ? 49 : 0);
        const isFree = !isPremium || price === 0;
        const volumeText = String(book.volume || "").trim();
        const issueText = String(book.issue || "").trim();
        const volLabel = volumeText ? (volumeText.toLowerCase().includes("vol") ? volumeText : `Vol ${volumeText}`) : "";
        const issLabel = issueText ? (issueText.toLowerCase().includes("issue") ? issueText : `Issue ${issueText}`) : "";
        const metaLine = [volLabel, issLabel].filter(Boolean).join(" · ") || (book.author ? stripMarkdown(String(book.author)).trim() : "");
        const bookCoverMarkup = buildCardImageMarkup(
            book,
            "wuas-physical-book-img",
            cleanTitle,
            400,
            600,
            false,
            "/cover-placeholder.svg"
        );
        if (cleanTitle && bookHref) {
            bookHtml = `
            <div class="wuas-home-dark-section">
                <div class="wuas-home-dark-head">
                    <h2 class="wuas-home-dark-heading">Book</h2>
                    <button type="button" class="wuas-home-dark-more-btn" id="wuas-home-dark-view-books">
                        <span>View all</span>${chevronSvg}
                    </button>
                </div>
                <a href="${escapeHtml(bookHref)}" class="wuas-dark-book-showcase" aria-label="${escapeHtml(cleanTitle)}">
                    <div class="wuas-physical-book-stage">
                        <div class="wuas-physical-book">
                            <div class="wuas-physical-book-cover">
                                ${bookCoverMarkup}
                                <span class="wuas-physical-book-spine" aria-hidden="true"></span>
                                <span class="wuas-physical-book-sheen" aria-hidden="true"></span>
                            </div>
                            <span class="wuas-physical-book-pages" aria-hidden="true"></span>
                        </div>
                    </div>
                    <div class="wuas-dark-book-info">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="wuas-dark-book-badge${isFree ? " is-free" : " is-premium"}">${isFree ? "Free Book" : "Premium Book"}</span>
                            ${buildAdminStatusBadgeHtml(book)}
                        </div>
                        <h3 class="wuas-dark-book-title">${escapeHtml(cleanTitle)}</h3>
                        ${metaLine ? `<p class="wuas-dark-book-meta tabular-nums">${escapeHtml(metaLine)}</p>` : ""}
                        ${book.transcription ? `<p class="wuas-dark-book-meta">📝 കേട്ടെഴുത്ത്: ${escapeHtml(book.transcription)}</p>` : ""}
                        <span class="wuas-dark-book-cta">${isFree ? "Read Book" : "View Book"}</span>
                    </div>
                </a>
            </div>`;
        }
    }

    if (!videosHtml && !darsHtml && !bookHtml) return "";
    return `<div class="wuas-home-dark-inner">${videosHtml}${darsHtml}${bookHtml}</div>`;
}

function wireHomeDarkBandInteractions(darkBand) {
    if (!darkBand) return;
    attachVideoThumbnailFallbacks(darkBand);
    attachDarsThumbnailFallbacks(darkBand);
    if (typeof scanImages === "function") scanImages(darkBand);

    darkBand.querySelector("#wuas-home-dark-view-videos")?.addEventListener("click", () => {
        stopActiveInlineVideo();
        switchToCategory("VIDEOS");
    });
    darkBand.querySelector("#wuas-home-dark-view-darses")?.addEventListener("click", () => {
        stopActiveInlineVideo();
        selectedDarsFolderId = "";
        switchToCategory("DARSES");
    });
    darkBand.querySelector("#wuas-home-dark-view-books")?.addEventListener("click", () => {
        stopActiveInlineVideo();
        switchToCategory("BOOKS");
    });

    darkBand.querySelectorAll("[data-home-open-dars]").forEach(btn => {
        btn.addEventListener("click", () => {
            const folderKey = btn.dataset.homeOpenDars || "";
            if (!folderKey) return;
            stopActiveInlineVideo();
            selectedDarsFolderId = folderKey;
            darsState.classSearch = "";
            darsState.visibleClassCount = DARS_CLASSES_PAGE_SIZE;
            try { history.pushState(null, "", `#darses/${encodeURIComponent(selectedDarsFolderId)}`); } catch (_) {}
            switchToCategory("DARSES", { skipHistory: true });
        });
    });

    darkBand.querySelectorAll("[data-update-video-card]").forEach(cardEl => {
        const mediaEl = cardEl.querySelector("[data-inline-media]");
        const ytId = cardEl.dataset.ytId || "";
        const youtubeUrl = cardEl.dataset.videoUrl || "";
        const title = cardEl.dataset.videoTitle || "Video";
        const itemId = cardEl.dataset.updateVideoId || "";
        cardEl.addEventListener("click", (e) => {
            const trigger = e.target.closest("[data-inline-play]");
            if (!trigger || !cardEl.contains(trigger)) return;
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !ytId) return;
            e.preventDefault();
            mountInlineYouTubePlayer({
                cardEl,
                mediaEl,
                triggerEl: trigger,
                ytId,
                youtubeUrl,
                title,
                itemId,
                variant: "updates"
            });
        });
    });
}

function resolveAutoFallbackUpdates(videos = [], _darsFolders = [], _darsClasses = []) {
    const candidates = [];
    const seen = new Set();

    const pushCandidate = (item) => {
        if (!item || !item.title || !item.key || seen.has(item.key) || isDarsUpdateItem(item)) return;
        seen.add(item.key);
        candidates.push(item);
    };

    getWuasStandaloneArticles(allArticles).filter(a => !a._isFallback).forEach(a => {
        const dateMs = parseUpdateTimestampMs(a.publishedAt || a.createdAt || a.updatedAt || a.date || 0)
            || parseTimestampMillis(a);
        const catText = a.category ? categoryLabel(normalizeCategoryName(a.category)) : "";
        pushCandidate({
            key: `article:${a.id}`,
            kind: "existing",
            sourceType: "article",
            sourceId: a.id,
            status: a.status,
            categoryLabel: catText || "Article",
            title: stripMarkdown(a.title || "").trim(),
            text: "",
            imageUrl: getSafeUpdateThumb(getHomeCardImageUrl(a, "") || getArticleImageUrl(a, "")),
            link: getStoryUrl(a),
            dateMs
        });
    });

    getBookCoverItems(allArticles.filter(b => canViewerAccessRecord(b, currentAuthSession.isAdmin))).filter(b => !b._isFallback).forEach(b => {
        const dateMs = parseUpdateTimestampMs(b.publishedAt || b.createdAt || b.updatedAt || b.date || 0)
            || parseTimestampMillis(b);
        pushCandidate({
            key: `book:${b.id}`,
            kind: "existing",
            sourceType: "book",
            sourceId: b.id,
            status: b.status,
            categoryLabel: "Book",
            title: stripMarkdown(b.title || "").trim(),
            text: "",
            imageUrl: getSafeUpdateThumb(getHomeCardImageUrl(b, "") || getArticleImageUrl(b, "")),
            link: getStoryUrl(b),
            dateMs
        });
    });

    (Array.isArray(videos) ? videos : []).filter(v => v && v.status === "published").forEach(v => {
        const parsed = parseYouTubeUrl(v.url || "");
        const ytId = v.videoId || (parsed.valid ? parsed.videoId : "");
        const thumb = resolveBestYouTubeVideoThumb(v.thumbnailUrl, ytId);
        pushCandidate({
            key: `video:${v.id}`,
            kind: "existing",
            sourceType: "video",
            sourceId: v.id,
            title: stripMarkdown(v.title || "").trim(),
            text: "",
            imageUrl: getSafeUpdateThumb(thumb),
            link: sanitizeHttpsUrl(parsed.valid ? parsed.canonicalUrl : (v.url || "")),
            videoMeta: v,
            dateMs: parseUpdateTimestampMs(v.createdAt || v.updatedAt || 0)
        });
    });

    candidates.sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0));
    return candidates;
}

function hydrateAdminUpdateItem(item, videos = [], _darsFolders = [], _darsClasses = []) {
    if (!item || isDarsUpdateItem(item)) return null;
    if (item.kind !== "existing") {
        return {
            ...item,
            link: sanitizeUpdateLink(item.link || ""),
            imageUrl: getSafeUpdateThumb(item.imageUrl || "")
        };
    }

    const st = item.sourceType;
    if (st === "article" || st === "book") {
        const found = allArticles.find(a => a && a.id === item.sourceId);
        if (found) {
            if (!canViewerAccessRecord(found, currentAuthSession.isAdmin)) {
                return null;
            }
            const catText = st === "book"
                ? "Book"
                : (found.category ? categoryLabel(normalizeCategoryName(found.category)) : "Article");
            return {
                ...item,
                status: found.status,
                categoryLabel: item.categoryLabel || catText,
                title: item.title || stripMarkdown(found.title || ""),
                imageUrl: getSafeUpdateThumb(item.imageUrl || getHomeCardImageUrl(found, "") || getArticleImageUrl(found, "")),
                link: getStoryUrl(found) || sanitizeUpdateLink(item.link || ""),
                dateMs: item.dateMs || parseUpdateTimestampMs(found.publishedAt || found.createdAt || found.updatedAt || found.date || 0) || parseTimestampMillis(found)
            };
        }
        if (hasFirestoreContent || appDataPromiseSettled) {
            return null;
        }
        return { ...item, link: sanitizeUpdateLink(item.link || ""), imageUrl: getSafeUpdateThumb(item.imageUrl || "") };
    }

    if (st === "video") {
        const found = (Array.isArray(videos) ? videos : []).find(v => v && v.id === item.sourceId);
        if (found) {
            const parsed = parseYouTubeUrl(found.url || "");
            const ytId = found.videoId || (parsed.valid ? parsed.videoId : "");
            const thumb = resolveBestYouTubeVideoThumb(found.thumbnailUrl, ytId);
            return {
                ...item,
                title: item.title || found.title,
                imageUrl: getSafeUpdateThumb(item.imageUrl || thumb),
                link: sanitizeHttpsUrl(parsed.valid ? parsed.canonicalUrl : (found.url || item.link || "")),
                videoMeta: found,
                dateMs: item.dateMs || parseUpdateTimestampMs(found.createdAt || found.updatedAt || 0)
            };
        }
        return { ...item, link: sanitizeUpdateLink(item.link || ""), imageUrl: getSafeUpdateThumb(item.imageUrl || "") };
    }

    return { ...item, link: sanitizeUpdateLink(item.link || ""), imageUrl: getSafeUpdateThumb(item.imageUrl || "") };
}

async function renderHomeUpdatesInto(container) {
    const section = container?.querySelector("#wuas-home-updates");
    const darkBand = container?.querySelector("#wuas-home-dark-band");
    if (!section && !darkBand) return;
    const reqId = ++homeUpdatesRequestId;

    try {
        const [setting, videos, darsResult] = await Promise.all([
            fetchHomeUpdatesSetting().catch(() => ({ items: [] })),
            (videosState.loaded && Array.isArray(videosState.items))
                ? Promise.resolve(videosState.items)
                : fetchVideos().then(items => {
                    videosState.items = Array.isArray(items) ? items : [];
                    videosState.loaded = true;
                    return videosState.items;
                }).catch(() => []),
            (darsState.loaded && Array.isArray(darsState.folders))
                ? Promise.resolve({ folders: darsState.folders, classes: darsState.classes })
                : fetchDarsData().then(res => {
                    darsState.folders = Array.isArray(res?.folders) ? res.folders : [];
                    darsState.classes = Array.isArray(res?.classes) ? res.classes : [];
                    darsState.loaded = true;
                    return res;
                }).catch(() => ({ folders: [], classes: [] }))
        ]);

        if (reqId !== homeUpdatesRequestId) return;
        if ((section && !section.isConnected) && (darkBand && !darkBand.isConnected)) return;

        const visibleAdminItems = (setting?.items || []).filter(it => it && it.visible !== false && !isDarsUpdateItem(it));
        const autoItems = resolveAutoFallbackUpdates(videos);
        const resolvedItems = visibleAdminItems.length > 0
            ? visibleAdminItems.map(it => hydrateAdminUpdateItem(it, videos)).filter(Boolean)
            : autoItems;

        // 1. LIGHT UPDATES SECTION — ONLY 2–3 latest Articles (exclude Books, Videos, and Darses completely)
        if (section && section.isConnected) {
            try {
                const pickedArticles = [];
                const seenArticleKeys = new Set();
                const pushArticleCard = (entry) => {
                    if (!entry || pickedArticles.length >= 3) return;
                    if (isDarsUpdateItem(entry) || isBookUpdateItem(entry) || entry.sourceType !== "article") return;
                    const title = stripMarkdown(entry.title || "").trim();
                    if (!title) return;
                    const dedupeKey = entry.key || (entry.sourceId ? `article:${entry.sourceId}` : entry.link || title);
                    if (seenArticleKeys.has(dedupeKey)) return;
                    seenArticleKeys.add(dedupeKey);
                    pickedArticles.push(entry);
                };

                resolvedItems.filter(it => it && it.sourceType === "article" && !isDarsUpdateItem(it) && !isBookUpdateItem(it)).forEach(pushArticleCard);
                autoItems.filter(it => it && it.sourceType === "article" && !isDarsUpdateItem(it) && !isBookUpdateItem(it)).forEach(pushArticleCard);

                if (pickedArticles.length === 0) {
                    section.innerHTML = "";
                    section.classList.add("hidden");
                } else {
                    section.innerHTML = `
                    <div class="wuas-updates-light-inner">
                        <div class="wuas-updates-head wuas-updates-head--light">
                            <h2 class="wuas-updates-heading wuas-updates-heading--light">Updates</h2>
                        </div>
                        <div class="wuas-updates-list wuas-updates-list--light">
                            ${pickedArticles.map(item => {
                                const catLabel = item.categoryLabel || UPDATE_TYPE_LABELS[item.sourceType] || "Article";
                                const dateText = formatUpdateDate(item.dateMs);
                                const statusBadge = buildAdminStatusBadgeHtml(item);
                                const fallbackSvg = UPDATE_FALLBACK_ICON_SVGS.article;
                                const thumbHtml = item.imageUrl
                                    ? `<div class="wuas-update-thumb wuas-update-thumb--light"><img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.title)}" class="wuas-update-thumb-img" width="96" height="72" loading="lazy" decoding="async" onerror="this.parentElement.classList.add('wuas-update-thumb--fallback');this.remove();"></div>`
                                    : `<div class="wuas-update-thumb wuas-update-thumb--light wuas-update-thumb--fallback" aria-hidden="true">${fallbackSvg}</div>`;
                                const innerHtml = `
                                    <div class="wuas-update-body">
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <span class="wuas-update-type wuas-update-type--light">${escapeHtml(catLabel)}</span>
                                            ${statusBadge}
                                        </div>
                                        <h3 class="wuas-update-title wuas-update-title--light">${escapeHtml(item.title)}</h3>
                                        ${dateText ? `<span class="wuas-update-date wuas-update-date--light tabular-nums">${escapeHtml(dateText)}</span>` : ""}
                                    </div>
                                    ${thumbHtml}
                                `;
                                const href = sanitizeUpdateLink(item.link || "");
                                if (!href) {
                                    return `<div class="wuas-update-row wuas-update-row--light wuas-update-row--static">${innerHtml}</div>`;
                                }
                                const isExternal = /^https:\/\//i.test(href);
                                return `<a class="wuas-update-row wuas-update-row--light" href="${escapeHtml(href)}"${isExternal ? ` target="_blank" rel="noopener noreferrer"` : ""}>${innerHtml}</a>`;
                            }).join("")}
                        </div>
                    </div>`;
                    section.classList.remove("hidden");
                }
            } catch (updatesErr) {
                console.warn("[Updates] Light section render fallback:", updatesErr?.message || updatesErr);
                section.classList.add("hidden");
            }
        }

        // 2. CONTINUOUS DARK SECTION — 2 Full-Width Inline Videos + 2 Dars Folders + 1 Physical Book Cover
        if (darkBand && darkBand.isConnected) {
            try {
                const pickedVideos = [];
                const seenVideoKeys = new Set();
                const pushVideoCard = (entry) => {
                    if (!entry || pickedVideos.length >= 2) return;
                    const rawUrl = entry.videoMeta?.url || entry.link || "";
                    const parsedYt = parseYouTubeUrl(rawUrl);
                    const ytId = entry.videoMeta?.videoId || (parsedYt.valid ? parsedYt.videoId : "") || extractDarsYouTubeId(rawUrl);
                    const youtubeUrl = sanitizeHttpsUrl(parsedYt.valid ? parsedYt.canonicalUrl : rawUrl) || (ytId ? `https://www.youtube.com/watch?v=${ytId}` : "");
                    if (!youtubeUrl) return;
                    const dedupeKey = entry.sourceId || ytId || youtubeUrl;
                    if (seenVideoKeys.has(dedupeKey)) return;
                    seenVideoKeys.add(dedupeKey);
                    const thumbUrl = resolveBestYouTubeVideoThumb(entry.imageUrl || entry.videoMeta?.thumbnailUrl, ytId);
                    const title = stripMarkdown(entry.title || entry.videoMeta?.title || "Untitled Video").trim();
                    pickedVideos.push({
                        id: entry.sourceId || entry.videoMeta?.id || "",
                        title,
                        youtubeUrl,
                        ytId,
                        thumbUrl,
                        duration: entry.videoMeta?.duration || ""
                    });
                };

                resolvedItems.filter(it => it && it.sourceType === "video").forEach(pushVideoCard);
                sortVideoItems((Array.isArray(videos) ? videos : []).filter(v => v && v.status === "published")).forEach(v => {
                    pushVideoCard({
                        sourceType: "video",
                        sourceId: v.id,
                        title: v.title,
                        imageUrl: v.thumbnailUrl,
                        link: v.url,
                        videoMeta: v
                    });
                });

                const publishedFolders = sortDarsFolders(
                    (Array.isArray(darsResult?.folders) ? darsResult.folders : []).filter(f => f && f.status === "published")
                ).slice(0, 2);
                const publishedClasses = (Array.isArray(darsResult?.classes) ? darsResult.classes : []).filter(c => c && c.status === "published");
                const featuredBook = pickFeaturedHomeBook(getBookCoverItems(allArticles));

                stopActiveInlineVideo();
                const bandHtml = buildHomeDarkBandHtml({
                    videos: pickedVideos,
                    darsFolders: publishedFolders,
                    darsClasses: publishedClasses,
                    book: featuredBook,
                    isLoading: false
                });
                darkBand.innerHTML = bandHtml;
                darkBand.classList.toggle("hidden", !bandHtml);
                if (bandHtml) {
                    wireHomeDarkBandInteractions(darkBand);
                }
            } catch (darkErr) {
                console.warn("[HomeDarkBand] Dark band render fallback:", darkErr?.message || darkErr);
            }
        }
    } catch (_) {
        if (section) section.classList.add("hidden");
    }
}

function renderCategoryFeed(container, category) {
    const targetNorm = slugifyCategory(normalizeCategoryName(category));
    const bookChapterIds = getBookChapterIds(allArticles);
    const matchesBookChapter = createBookChapterMatcher(allArticles);
    const isChapter = a => isChapterEntity(a) || bookChapterIds.has(a.id) || matchesBookChapter(a);
    const isBookCover = (a) => ((a.type || "").toUpperCase() === "BOOK" || (a.type || "").toLowerCase() === "free" || (a.type || "").toLowerCase() === "premium" || a.isBook === true) && !isChapter(a);

    const deduplicatedStandalone = deduplicateHomeArticles(allArticles.filter(a =>
        canViewerAccessRecord(a, currentAuthSession.isAdmin) && !isBookCover(a) && !isChapter(a)
    ));
    const filtered = deduplicatedStandalone.filter(a => getArticleCategoryId(a) === targetNorm);

    if (filtered.length === 0) {
        if (allArticles.length === 0) return; // Keep skeleton while articles load
        let emptyHtml = `
        <div class="category-filter-banner flex items-center justify-between p-3.5 mb-5 rounded-2xl bg-white/60 dark:bg-[#12141d]/70 backdrop-blur-md border border-[#ebdccb] dark:border-white/10">
            <div class="flex items-center gap-2">
                <span class="text-xs font-bold text-[#8c7a6b] dark:text-[#94a3b8]">വിഭാഗം:</span>
                <span class="category-glass-badge">
                    <span class="font-english text-xs font-black tracking-widest uppercase">${escapeHtml(categoryLabel(category))}</span>
                </span>
            </div>
            <button class="show-all-home-btn text-xs font-bold text-[#b4532c] hover:text-[#923e1b] dark:text-[#f87171] dark:hover:text-white transition flex items-center gap-1 font-english">
                <span>&larr; ALL ARTICLES</span>
            </button>
        </div>
        <div class="article-glass-card p-10 sm:p-14 text-center cursor-default space-y-4">
            <div class="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 mx-auto flex items-center justify-center">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z"/></svg>
            </div>
            <h3 class="text-base sm:text-lg font-bold text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">ഈ വിഭാഗത്തിൽ ലേഖനങ്ങളില്ല</h3>
            <p class="text-xs text-[#8c7a6b] dark:text-[#94a3b8] max-w-sm mx-auto font-['Noto_Sans_Malayalam']">തിരഞ്ഞെടുത്ത വിഭാഗത്തിൽ പുതിയ ലേഖനങ്ങൾ ഉടൻ പ്രസിദ്ധീകരിക്കും.</p>
            <button class="show-all-home-btn mt-2 px-5 py-2.5 rounded-full bg-[#b4532c] text-white text-xs font-bold hover:bg-[#923e1b] transition shadow-md font-english">
                &larr; ALL ARTICLES
            </button>
        </div>
        `;
        container.innerHTML = emptyHtml;
        container.querySelectorAll(".show-all-home-btn").forEach(btn => {
            btn.addEventListener("click", () => switchToCategory("ALL"));
        });
        return;
    }

    // Filter indicator banner with 'SHOW ALL' button to return home
    let html = `
    <div class="category-filter-banner flex items-center justify-between p-3.5 mb-5 rounded-2xl bg-white/60 dark:bg-[#12141d]/70 backdrop-blur-md border border-[#ebdccb] dark:border-white/10">
        <div class="flex items-center gap-2">
            <span class="text-xs font-bold text-[#8c7a6b] dark:text-[#94a3b8]">വിഭാഗം:</span>
            <span class="category-glass-badge">
                <span class="font-english text-xs font-black tracking-widest uppercase">${escapeHtml(categoryLabel(category))}</span>
            </span>
            <span class="text-xs text-[#8c7a6b] dark:text-[#94a3b8]">(${filtered.length} ലേഖനങ്ങൾ)</span>
        </div>
        <button class="show-all-home-btn text-xs font-bold text-[#b4532c] hover:text-[#923e1b] dark:text-[#f87171] dark:hover:text-white transition flex items-center gap-1 font-english">
            <span>&larr; ALL ARTICLES</span>
        </button>
    </div>
    `;

    // Hero card is the latest article in this category
    html += buildFeaturedCard(filtered[0], true);

    if (filtered.length > 1) {
        const rest = filtered.slice(1);
        html += `<div class="category-section-block mt-6">`;
        html += buildCategorySectionHeader(category, false, true);
        html += `<div class="category-cards-list space-y-3 mt-3">`;
        rest.forEach(art => { html += buildCompactRecentCard(art); });
        html += `</div></div>`;
    }

    container.innerHTML = html;

    const showAllBtn = container.querySelector(".show-all-home-btn");
    if (showAllBtn) {
        showAllBtn.addEventListener("click", () => switchToCategory("ALL"));
    }
}

/* ─── Category Section Header: glass badge + show-more pill ─── */
function buildCategorySectionHeader(cat, hasMore, isFilteredView = false, theme = null) {
    const label = cat === "ALL" ? "പുതിയ ലേഖനങ്ങൾ" : categoryLabel(cat);
    const t = theme || getCategoryTheme();
    const showMoreBtn = (hasMore && !isFilteredView)
        ? `<a href="${escapeHtml(categoryUrl(cat))}" class="show-more-pill" data-category="${escapeHtml(cat)}" title="${escapeHtml(label)} വിഭാഗത്തിലെ എല്ലാ ലേഖനങ്ങളും കാണുക" style="border-color: ${t.color}40; color: ${t.color};">
            <span class="font-english">VIEW ALL</span>
            <span class="opacity-70 text-[9px] font-['Noto_Sans_Malayalam'] hidden sm:inline">(എല്ലാം കാണുക)</span>
            <span class="text-xs">&rsaquo;</span>
           </a>`
        : ``;

    return `
    <div class="category-section-header flex items-center justify-between mb-2">
        ${categoryTag(cat, { variant: 'section-header', theme: t, displayText: label })}
        ${showMoreBtn}
    </div>`;
}

/* ─── Show-More → switch to category filter ─── */
function attachShowMoreListeners() {
    document.querySelectorAll(".show-more-pill:not([data-listener])").forEach(btn => {
        btn.dataset.listener = "true";
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            const cat = btn.dataset.category;
            switchToCategory(cat);
        });
    });
    attachBookShelfListeners();
}

function attachBookShelfListeners() {
    const loadMoreBtn = document.getElementById("shelf-load-more-btn");
    if (!loadMoreBtn) return;

    loadMoreBtn.onclick = function() {
        const grid = document.getElementById("shelf-books-grid");
        if (!grid) return;

        const hiddenCards = grid.querySelectorAll(".premium-book-card-wrap.hidden");
        const toShow = Math.min(4, hiddenCards.length);
        for (let i = 0; i < toShow; i++) {
            hiddenCards[i].classList.remove("hidden");
        }

        const remaining = grid.querySelectorAll(".premium-book-card-wrap.hidden");
        if (remaining.length === 0) {
            const container = loadMoreBtn.parentElement;
            if (container) container.classList.add("hidden");
            loadMoreBtn.style.display = "none";
        }
    };
}

function switchToCategory(cat, options = {}) {
    stopActiveInlineVideo();
    const skipHistory = Boolean(options?.skipHistory);
    const skipScroll = Boolean(options?.skipScroll);
    if (typeof window.showNuqthaView === "function") {
        window.showNuqthaView("articles");
    }
    const norm = normalizeCategoryName(cat);
    const normUpper = (norm || "").toUpperCase();
    const isBooks = ["BOOK", "BOOKS"].includes(normUpper);
    const isSpecialSection = ["ARTICLES_ALL", "VIDEOS", "DARSES"].includes(normUpper);
    const upper = !norm || normUpper === "ALL"
        ? "ALL"
        : normUpper === "SAVED"
            ? "SAVED"
            : isBooks
                ? "BOOKS"
                : isSpecialSection
                    ? normUpper
                    : slugifyCategory(norm).toUpperCase();
    const categoryChanged = currentCategory !== upper;
    currentCategory = upper;
    const drawerLink = [...document.querySelectorAll("#sidebar-drawer .drawer-nav-item")]
        .find(item => (item.dataset.category || "").toUpperCase() === upper);
    setDrawerCurrentLink(drawerLink || null);
    clearSearch(false);

    // Update active state on top nav links & floating bottom nav
    const articlesBtn = document.getElementById("articles-dropdown-btn");
    const booksLink = document.getElementById("nav-books-link");
    const isBook = isBooks;

    if (booksLink) booksLink.classList.toggle("active", isBook);
    if (articlesBtn) articlesBtn.classList.toggle("active", !isBook && upper !== "ALL" && upper !== "VIDEOS" && upper !== "DARSES");

    syncActiveNavState(upper);

    // Update page title & URL hash
    if (upper === "ALL") {
        document.title = "WUAS | Articles, Books, Videos & Darses";
        if (!skipHistory && window.location.hash && window.location.hash !== "#home") {
            try {
                history.pushState(null, "", window.location.pathname + window.location.search);
            } catch (_) {}
        }
    } else {
        const specialLabels = {
            ARTICLES_ALL: "Articles",
            VIDEOS: "Videos",
            DARSES: "Darses & Classes",
            SAVED: "Saved Items"
        };
        const catName = isBook ? "Books" : (specialLabels[upper] || categoryLabel(upper));
        document.title = `${catName} | WUAS`;
        const slug = isBook
            ? "books"
            : upper === "ARTICLES_ALL"
                ? "articles"
                : upper === "VIDEOS"
                    ? "videos"
                    : upper === "DARSES"
                        ? "darses"
                        : upper === "SAVED"
                            ? "saved"
                            : categorySlug(norm);
        const newHash = "#" + slug;
        if (!skipHistory && window.location.hash !== newHash) {
            try {
                history.pushState(null, "", newHash);
            } catch (_) {}
        }
    }

    if (categoryChanged) {
        renderFeed();
    }
    if (!skipScroll && categoryChanged) {
        const feedEl = document.getElementById("feed-container");
        if (feedEl) feedEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    saveHomeNavState();
}

window.switchToCategory = switchToCategory;
window.filterBySavedArticles = function() {
    switchToCategory("SAVED");
};

/* ═══════════ Format Markdown/Rich Text (Render helper only) ═══════════ */
function formatRichContent(rawText, contentStyle = "") {
    if (!rawText || typeof rawText !== "string") return "";

    // 1. Clean Rendering: Collapse 3+ line breaks to standard double line break
    let cleaned = rawText
        .trim()
        .replace(/(?:\r?\n){3,}/g, "\n\n")
        .replace(/(?:<br\s*\/?>\s*){3,}/gi, "<br><br>");

    // 2. Strip clashing inline styles (font-size, color, font-family, line-height, text-align: justify)
    // while strictly keeping classes like text-marker, font-black, highlight-glass-card
    cleaned = cleaned.replace(/style\s*=\s*(["'])(.*?)\1/gi, (match, quote, styleStr) => {
        const kept = styleStr
            .split(";")
            .map(s => s.trim())
            .filter(rule => {
                if (!rule) return false;
                const lower = rule.toLowerCase();
                if (lower.startsWith("font-size") ||
                    lower.startsWith("font-family") ||
                    lower.startsWith("line-height") ||
                    lower.startsWith("color") ||
                    lower.includes("text-align: justify") ||
                    lower.includes("text-align:justify")) {
                    return false;
                }
                return true;
            })
            .join("; ");
        return kept ? `style="${kept}"` : "";
    });

    const paragraphs = cleaned
        .split(/\r?\n\r?\n/)
        .map(p => p.trim())
        .filter(p => {
            if (!p) return false;
            // Filter out empty HTML paragraphs like <p></p> or <p>&nbsp;</p>
            const stripped = p.replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, "").trim();
            if (!stripped && !p.includes("<img") && !p.includes("![") && !p.includes(":::")) return false;
            return true;
        });

    const formatAppInlineText = (rawText, strongCls = "font-black") => {
        return String(rawText ?? "")
            .replace(/<\s*(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, "")
            .replace(/<\s*(script|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, "")
            .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
            .replace(/javascript\s*:/gi, "")
            .replace(/\*\*(.*?)\*\*/g, `<strong class="${strongCls}">$1</strong>`)
            .replace(/==(.*?)==/g, '<mark class="text-marker">$1</mark>')
            .replace(/\[sup\]([\s\S]*?)\[\/sup\]/gi, "<sup>$1</sup>")
            .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, "<sup>$1</sup>")
            .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, "<sub>$1</sub>")
            .replace(/\[size\s*=\s*([0-9]+(?:\.[0-9]+)?)(em|px)?\]([\s\S]*?)\[\/size\]/gi, (_, numStr, unit, inner) => {
                const num = parseFloat(numStr);
                if (!Number.isFinite(num)) return inner;
                const resolvedUnit = (unit || "em").toLowerCase() === "px" ? "px" : "em";
                const clamped = resolvedUnit === "px"
                    ? Math.min(32, Math.max(12, Math.round(num)))
                    : Math.min(2.0, Math.max(0.75, Math.round(num * 100) / 100));
                return `<span class="wuas-inline-fs" style="font-size: ${clamped}${resolvedUnit};">${inner}</span>`;
            });
    };

    return paragraphs
        .map(paragraph => {
            const p = paragraph.trim();

            // Dedicated Highlight Card Callout: :::highlight ... ::: or > [!NOTE]
            if (p.startsWith(":::highlight") && p.endsWith(":::")) {
                const inner = p.replace(/^:::highlight\s*/, "").replace(/\s*:::$/, "").trim();
                const formattedInner = formatAppInlineText(inner, "font-black");
                return `<div class="highlight-glass-card"><p>${formattedInner}</p></div>`;
            }

            // Subheadings: H2 (## ) and H3 (### )
            if (p.startsWith("## ")) {
                return `<h2 class="article-h2 text-xl font-bold mt-6 mb-2 text-[var(--text)] dark:text-white">${formatAppInlineText(p.replace("## ", ""), "font-black")}</h2>`;
            }
            if (p.startsWith("### ")) {
                return `<h3 class="article-h3 text-lg font-bold mt-4 mb-2 text-[var(--text)] dark:text-white">${formatAppInlineText(p.replace("### ", ""), "font-black")}</h3>`;
            }

            // Editorial Blockquote
            if (p.startsWith("> ")) {
                const quoteText = formatAppInlineText(p.replace(/^>\s*/, "").trim(), "font-black");
                return `<blockquote class="editorial-quote"><p>${quoteText}</p></blockquote>`;
            }

            // Inline Image with Layout/Size: ![caption|size](url) or ![caption](url)
            const imgMatch = p.match(/^!\[(.*?)(?:\|(small|medium|full))?\]\((.*?)\)$/);
            if (imgMatch) {
                const caption = imgMatch[1] || "";
                const url = imgMatch[3];
                return `
                    <figure class="article-image-wrap my-6">
                        <img src="${url}" alt="${caption}" class="w-full h-auto rounded-2xl mx-auto block" loading="lazy" decoding="async">
                        ${caption && caption !== "ചിത്രം" ? `<figcaption class="p-2 text-center text-xs text-[#8c7a6b] dark:text-[#94a3b8]">${caption}</figcaption>` : ''}
                    </figure>
                `;
            }

            // Parse bold (**text**), highlight (==text==), superscript, and inline font size
            const formatted = formatAppInlineText(p, "font-black text-[var(--text)] dark:text-white");

            return `<p class="reading-p" ${contentStyle || ""}>${formatted}</p>`;
        })
        .join("");
}

/* ═══════════ Helper: Strip Markdown Artifacts ═══════════ */
function stripMarkdown(text) {
    if (!text || typeof text !== "string") return "";
    return text
        .replace(/:::highlight[\s\S]*?:::/g, "")
        .replace(/!\[.*?\](?:\(.*?\))?/g, "")
        .replace(/\[size\s*=\s*[^\]]+\]([\s\S]*?)\[\/size\]/gi, "$1")
        .replace(/\[sup\]([\s\S]*?)\[\/sup\]/gi, "$1")
        .replace(/<\/?(?:sup|sub|span)[^>]*>/gi, "")
        .replace(/==(.*?)==/g, "$1")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/\*(.*?)\*/g, "$1")
        .replace(/#{1,6}\s+/g, "")
        .replace(/>\s+/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

/* ═══════════ Category Theme Helper & Subtle Variations ═══════════ */
function getCategoryTheme() {
    return {
        color: "#b4532c",
        darkColor: "#f87171",
        sectionBorder: "border-[#ebdccb] dark:border-white/10",
        cardBorder: "border-[#ebdccb] dark:border-white/10 hover:border-[#b4532c]/40",
        bgTint: "from-white/40 to-transparent dark:from-white/[0.02] dark:to-transparent",
        badgeBg: "bg-[#b4532c]/10 dark:bg-[#b4532c]/20",
        badgeText: "text-[#b4532c] dark:text-[#f87171]",
        badgeBorder: "border-[#ebdccb] dark:border-white/20",
        accentGrad: "bg-[#efece5] dark:bg-[#151822]"
    };
}

function buildNeutralCardPlaceholder(iconClass = "w-7 h-7 opacity-55") {
    return `<div class="nuqtha-img-placeholder-neutral hidden" data-nuqtha-image-placeholder hidden aria-hidden="true"><svg class="${iconClass}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z"/></svg></div>`;
}

/* ═══════════ Category Featured Card (Larger & More Prominent) ═══════════ */
function buildCategoryFeaturedCard(art, theme = null) {
    if (!art) return "";
    const t = theme || getCategoryTheme();
    const cleanTitle = stripMarkdown(art.title);
    const rawPreview = art.excerpt || (art.content ? art.content.substring(0, 160) : "");
    const cleanPreview = stripMarkdown(rawPreview);
    const preview = cleanPreview.substring(0, 150) + (cleanPreview.length > 150 ? "…" : "");
    const titleStyle = art.titleColor ? `style="color: ${art.titleColor};"` : '';
    const contentStyle = art.contentColor ? `style="color: ${art.contentColor};"` : '';

    const authorName = art.author || "WUAS";
    const authorInitial = authorName.trim().charAt(0) || "W";
    const authorPhoto = (art && art.authorPhoto) || getAuthorPhoto(authorName, siteAuthorsMap) || "";
    const categoryImage = buildCardImageMarkup(art, "w-full h-full object-cover transition-transform duration-700 group-hover:scale-105", cleanTitle, 1200, 675, false, "");
    const hasSlotSource = hasPendingOrImmediateCardImage(art);

    return `
    <article class="category-featured-card group cursor-pointer hover:shadow-xl transition-all duration-300 ${t.cardBorder}" data-id="${art.id}">
        <div class="block stretched-card-wrap">
            <!-- Large Prominent Cover Image -->
            <div class="nuqtha-img-slot relative w-full aspect-[16/9] sm:aspect-[21/9] overflow-hidden${hasSlotSource ? "" : " is-image-empty"}">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${buildNeutralCardPlaceholder("w-8 h-8 opacity-55")}
                ${categoryImage}
                <div class="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent z-[2] pointer-events-none"></div>
                <!-- Floating Category Label -->
                <div class="absolute top-3 left-3 sm:top-4 sm:left-4 z-10 flex items-center gap-2">
                    ${categoryTag(art.category, { variant: 'category-featured-badge', theme: t })}
                    ${buildAdminStatusBadgeHtml(art)}
                </div>
            </div>

            <!-- Content Area with Bolder Typography -->
            <div class="p-4 sm:p-6 space-y-2.5 sm:space-y-3">
                <h3 class="text-xl sm:text-2xl md:text-[1.65rem] font-black text-[#1e1b18] dark:text-white leading-snug tracking-tight group-hover:text-[${t.color}] transition-colors" ${titleStyle}>
                    <a href="${getStoryUrl(art)}" class="stretched-card-link text-inherit">${cleanTitle}</a>
                </h3>

                ${preview ? `
                <p class="text-xs sm:text-sm text-[#5a4b41] dark:text-[#cbd5e1] line-clamp-2 sm:line-clamp-3 leading-relaxed" ${contentStyle}>
                    ${preview}
                </p>
                ` : ''}

                <!-- Author Row -->
                <div class="flex items-center justify-start pt-3 border-t border-[#ebdccb]/60 dark:border-white/10 gap-2 flex-wrap">
                    <div class="flex items-center gap-2.5">
                        <div class="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-[#ebdccb]/80 dark:bg-white/10 text-[#7a4124] dark:text-[#f8fafc] font-black text-xs flex items-center justify-center flex-shrink-0 overflow-hidden">
                            ${authorPhoto ? `<img src="${authorPhoto}" alt="${authorName}" width="32" height="32" class="w-full h-full object-cover" loading="lazy" decoding="async">` : authorInitial}
                        </div>
                        <div class="flex flex-col">
                            <span class="text-xs sm:text-sm font-bold text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">
                                ${authorName}
                            </span>
                            ${art.transcription ? `<span class="text-[10px] sm:text-[11px] font-semibold text-[#8c7a6b] dark:text-[#cbd5e1] font-['Noto_Sans_Malayalam']">📝 ${art.transcription}</span>` : ''}
                        </div>
                    </div>

                </div>
            </div>
        </div>
    </article>
    `;
}

/* ═══════════ 1. Featured Article Card (Clean Compact Editorial) ═══════════ */
function buildFeaturedCard(art, eager = false) {
    if (!art) return "";
    const cleanTitle = stripMarkdown(art.title);
    const rawPreview = art.excerpt || (art.content ? art.content.substring(0, 140) : "");
    const cleanPreview = stripMarkdown(rawPreview);
    const preview = cleanPreview.substring(0, 130) + (cleanPreview.length > 130 ? "…" : "");
    const titleStyle = art.titleColor && art.titleColor !== "#1e1b18" ? `style="color: ${art.titleColor};"` : "";
    const contentStyle = art.contentColor && art.contentColor !== "#2b2118" ? `style="color: ${art.contentColor};"` : "";

    const authorName = art.author || "WUAS";
    const authorInitial = authorName.trim().charAt(0) || "W";
    const authorPhoto = (art && art.authorPhoto) || getAuthorPhoto(authorName, siteAuthorsMap) || "";
    const featuredImage = buildCardImageMarkup(art, "w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]", cleanTitle, 960, 540, eager, "");
    const hasSlotSource = hasPendingOrImmediateCardImage(art);
    const catText = categoryLabel(art.category || "Article");

    return `
    <article class="featured-article-card wuas-editorial-lead group cursor-pointer" data-id="${art.id}">
        <div class="block stretched-card-wrap">
            <div class="featured-cover-container nuqtha-img-slot relative w-full aspect-[16/9] overflow-hidden${hasSlotSource ? "" : " is-image-empty"}">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${buildNeutralCardPlaceholder("w-7 h-7 opacity-45")}
                ${featuredImage}
            </div>
            <div class="wuas-editorial-lead-body">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="wuas-editorial-kicker">${escapeHtml(catText)}</span>
                    ${buildAdminStatusBadgeHtml(art)}
                </div>
                <h2 class="featured-title wuas-editorial-lead-title" ${titleStyle}>
                    <a href="${getStoryUrl(art)}" class="stretched-card-link text-inherit">${cleanTitle}</a>
                </h2>
                ${preview ? `<p class="wuas-editorial-lead-excerpt line-clamp-2" ${contentStyle}>${preview}</p>` : ""}
                <div class="wuas-editorial-author-row">
                    <span class="wuas-editorial-avatar">
                        ${authorPhoto ? `<img src="${authorPhoto}" alt="${escapeHtml(authorName)}" width="32" height="32" class="w-full h-full object-cover" loading="lazy" decoding="async">` : escapeHtml(authorInitial)}
                    </span>
                    <span class="wuas-editorial-author-name">${escapeHtml(authorName)}</span>
                </div>
            </div>
        </div>
    </article>
    `;
}

/* ═══════════ 2. Compact Horizontal Editorial Article Row ═══════════ */
function buildCompactRecentCard(art, theme = null) {
    if (!art) return "";
    const cleanTitle = stripMarkdown(art.title);
    const titleStyle = art.titleColor && art.titleColor !== "#1e1b18" ? `style="color: ${art.titleColor};"` : "";

    const authorName = (art && art.author) || "WUAS";
    const authorInitial = authorName.trim().charAt(0) || "W";
    const authorPhoto = (art && art.authorPhoto) || getAuthorPhoto(authorName, siteAuthorsMap) || "";
    const catText = categoryLabel(art.category || "Article");
    const compactImage = buildCardImageMarkup(art, "w-full h-full object-cover object-[50%_20%] transition-transform duration-500 group-hover:scale-[1.04]", cleanTitle, 320, 240, false, "");
    const hasSlotSource = hasPendingOrImmediateCardImage(art);

    return `
    <article class="compact-recent-card wuas-editorial-row group cursor-pointer" data-id="${art.id}">
        <div class="wuas-editorial-row-inner stretched-card-wrap">
            <div class="wuas-editorial-row-copy min-w-0 flex-1">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="wuas-editorial-kicker">${escapeHtml(catText)}</span>
                    ${buildAdminStatusBadgeHtml(art)}
                </div>
                <h4 class="wuas-editorial-row-title line-clamp-2" ${titleStyle}>
                    <a href="${getStoryUrl(art)}" class="stretched-card-link text-inherit">${cleanTitle}</a>
                </h4>
                <div class="wuas-editorial-author-row wuas-editorial-author-row--sm">
                    <span class="wuas-editorial-avatar wuas-editorial-avatar--sm">
                        ${authorPhoto ? `<img src="${authorPhoto}" alt="${escapeHtml(authorName)}" width="20" height="20" class="w-full h-full object-cover" loading="lazy" decoding="async">` : escapeHtml(authorInitial)}
                    </span>
                    <span class="wuas-editorial-author-name">${escapeHtml(authorName)}</span>
                </div>
            </div>
            <div class="wuas-editorial-row-thumb nuqtha-img-slot${hasSlotSource ? "" : " is-image-empty"}">
                <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                ${buildNeutralCardPlaceholder("w-5 h-5 opacity-45")}
                ${compactImage}
            </div>
        </div>
    </article>
    `;
}

/* ═══════════ Backward Compatibility buildCard ═══════════ */
function buildCard(art) {
    return buildFeaturedCard(art);
}

/* ═══════════ Interactive Book / Article Series Widget ═══════════ */
function buildBookWidget(seriesName, articles) {
    if (!articles || articles.length === 0) return '';
    const totalCount = articles.length;

    const itemsHtml = articles.map((art, idx) => {
        const titleStyle = art.titleColor ? `style="color: ${art.titleColor};"` : '';
        return `
        <div class="playlist-item-row group/row cursor-pointer stretched-card-wrap" data-id="${art.id}">
            <div class="playlist-index-badge">
                <span>0${idx + 1}</span>
            </div>
            <div class="playlist-item-info min-w-0 flex-1">
                <h5 class="playlist-item-title line-clamp-1 group-hover/row:text-[#0B6E8A] dark:group-hover/row:text-[#6CC4DA] transition-colors" ${titleStyle}>
                    <a href="${getStoryUrl(art)}" class="stretched-card-link text-inherit">${art.title}</a>
                </h5>
                <div class="flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                    ${categoryTag(art.category, { className: 'hover:underline font-bold text-[#0B6E8A] dark:text-[#6CC4DA]' })}
                </div>
            </div>
            <div class="playlist-play-icon text-[#b4532c] dark:text-[#f87171] opacity-70 group-hover/row:opacity-100 group-hover/row:translate-x-1 transition-all">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 5l7 7-7 7"/></svg>
            </div>
        </div>
        `;
    }).join('');

    return `
    <div class="playlist-glass-card mt-7 mb-3 overflow-hidden" data-playlist="${seriesName}">
        <div class="playlist-header flex items-center justify-between p-4 sm:p-5 border-b border-[#ebdccb]/60 dark:border-white/10">
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-2xl bg-blue-600/10 dark:bg-blue-400/10 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0 font-black">
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/></svg>
                </div>
                <div>
                    <span class="text-[10px] font-black tracking-widest uppercase font-english text-blue-600 dark:text-blue-400">SERIES / COLLECTION</span>
                    <h3 class="text-base sm:text-lg font-black text-[#1e1b18] dark:text-[#f8fafc] font-['Manjari',sans-serif] leading-tight">
                        ${seriesName}
                    </h3>
                </div>
            </div>
            <div class="playlist-count-pill font-english text-xs font-bold px-3 py-1 rounded-full bg-white/70 dark:bg-white/10 text-blue-600 dark:text-blue-400 border border-[#ebdccb] dark:border-white/15">
                ${totalCount} Articles
            </div>
        </div>
        <div class="playlist-items-list p-3 sm:p-4 space-y-2">
            ${itemsHtml}
        </div>
    </div>
    `;
}

/* ═══════════ Book / Edition Collection Card (Risala Update Style) ═══════════ */
function buildBookCard(book, articles) {
    if (!book) return "";
    const cleanTitle = stripMarkdown(book.title);
    const count = articles.length;
    const hasCoverSource = hasBookCoverSource(book);
    const coverImage = buildCardImageMarkup(book, "w-full h-full object-cover transition-transform duration-700 group-hover:scale-105", `${cleanTitle} cover`, 600, 800, false, "/cover-placeholder.svg");

    return `
    <div class="book-glass-card group cursor-pointer overflow-hidden transition-all duration-300 flex flex-col" data-id="${book.id}">
        <!-- Cover Image Container (Vertical Magazine Style) -->
        <div class="relative w-full aspect-[3/4] overflow-hidden bg-[#1e1b18]">
            ${coverImage}
            <div class="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-60"></div>
        </div>
        <!-- Bottom Risala-Style Banner -->
        <div class="bg-[#b4532c] text-white p-4 text-center space-y-1 group-hover:bg-[#923e1b] transition-colors">
            <h3 class="text-sm sm:text-base font-bold tracking-tight font-['Anek_Malayalam']">
                ${cleanTitle}
            </h3>
            <p class="text-[11px] text-white/90 font-english uppercase tracking-wider font-bold">
                Volume 15 • ${count} Articles
            </p>
        </div>
    </div>
    `;
}

/* ═══════════ Attach Click → Direct Navigation ═══════════ */
function attachCardListeners() {
    document.querySelectorAll(".featured-article-card, .category-featured-card, .compact-recent-card, .carousel-card, .playlist-item-row, .article-glass-card, .book-glass-card, .premium-book-card").forEach(card => {
        if (card.dataset.cardListenersAttached === "true") return;
        card.dataset.cardListenersAttached = "true";

        const warmBookPage = () => {
            const art = allArticles.find(a => a.id === card.dataset.id);
            if (!art) return;
            indexArticleSlugs([art]);
            if (!isBookEntity(art)) return;
            const storyPath = getStoryUrl(art);
            const routeSlug = storyPath.split("/").filter(Boolean).pop();
            const chapters = filterAndSortChapters(art, allArticles);
            const lightData = prefetchBookPage({ ...art, slug: routeSlug || art.slug || art.bookSlug }, chapters.length);
            if (lightData) saveBookChapterListCache(lightData.slug, chapters);
        };
        card.addEventListener("pointerenter", warmBookPage, { once: true });
        card.addEventListener("focusin", warmBookPage, { once: true });
        card.addEventListener("touchstart", warmBookPage, { once: true, passive: true });
        card.addEventListener("click", function (e) {
            saveHomeNavState();
            warmBookPage();
            // Direct navigation to article.html
            const id = this.dataset.id;
            const art = allArticles.find(a => a.id === id);
            if (art) indexArticleSlugs([art]);
            if (id && !e.target.closest("button") && !e.target.closest("a")) {
                if (art && ((art.type || "").toUpperCase() === "BOOK" || art.isBook === true)) {
                    // Open Book index page/modal
                    openBookIndex(art);
                } else {
                    window.location.href = getStoryUrl(art || { id });
                }
            }
        });
    });
}

function openBookIndex(book) {
    saveHomeNavState();
    if (book) {
        const storyPath = getStoryUrl(book);
        const routeSlug = storyPath.split("/").filter(Boolean).pop();
        const chapters = filterAndSortChapters(book, allArticles);
        const lightData = prefetchBookPage({ ...book, slug: routeSlug || book.slug || book.bookSlug }, chapters.length);
        if (lightData) saveBookChapterListCache(lightData.slug, chapters);
    }
    window.location.href = getStoryUrl(book);
}

/* ═══════════ Empty State ═══════════ */
function renderEmpty(message) {
    const container = document.getElementById("feed-container");
    if (!container) return;
    container.innerHTML = `
    <div class="article-glass-card p-10 sm:p-14 text-center cursor-default hover:transform-none" style="cursor: default;">
        <div class="w-14 h-14 rounded-full bg-[#b4532c]/10 text-[#b4532c] flex items-center justify-center mx-auto mb-5">
            <svg class="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M19 20H5a2 2 0 01-2-2V6a2 2 0 012-2h10a2 2 0 012 2v1m2 13a2 2 0 01-2-2V7m2 13a2 2 0 002-2V9a2 2 0 00-2-2h-2m-4-3H9M7 16h6M7 8h6v4H7V8z"/></svg>
        </div>
        <p class="text-lg font-bold text-[#4a3b32] mb-2">${message}</p>
    </div>`;
}

/* ═══════════ Option 2: Full Screen Reader Overlay ═══════════ */
window.openFullScreenReader = function(id) {
    const art = allArticles.find(a => a.id === id);
    if (!art) return;
    window.currentActiveArticle = art;

    const storyUrl = getStoryUrl(art);
    try {
        history.pushState({ readerOpen: true, articleId: id }, "", storyUrl);
    } catch (e) {}

    const overlay = document.getElementById("fullscreen-reader-overlay");
    if (!overlay) return;

    const readerTitleEl = document.getElementById("reader-title");
    readerTitleEl.textContent = art.title;
    if (art.titleColor) {
        readerTitleEl.style.color = art.titleColor;
    } else {
        readerTitleEl.style.color = '';
    }

    const catEl = document.getElementById("reader-category");
    if (catEl) {
        catEl.textContent = categoryLabel(art.category);
        catEl.href = categoryUrl(art.category);
        catEl.onclick = (e) => {
            e.preventDefault();
            window.closeFullScreenReader(true);
            switchToCategory((art.category || 'HISTORY').toUpperCase());
        };
    }
    const authorEl = document.getElementById("reader-author");
    if (authorEl) authorEl.textContent = art.author || "WUAS";

    const transContainer = document.getElementById("reader-transcription-container");
    const transEl = document.getElementById("reader-transcription");
    if (transContainer && transEl) {
        if (art.transcription) {
            transEl.textContent = art.transcription;
            transContainer.classList.remove("hidden");
        } else {
            transContainer.classList.add("hidden");
        }
    }

    const dateEl = document.getElementById("reader-date");
    if (dateEl) dateEl.textContent = "";

    const contentStyle = art.contentColor ? `style="color: ${art.contentColor};"` : '';
    const contentColorStyle = contentStyle;

    const contentEl = document.getElementById("reader-content");
    if (contentEl) contentEl.innerHTML = formatRichContent(art.content || art.excerpt || "", contentColorStyle);
    if (overlay) overlay.classList.remove("hidden");
    document.body.style.overflow = "hidden";
};

window.closeFullScreenReader = function(triggerHistoryBack = false) {
    const overlay = document.getElementById("fullscreen-reader-overlay");
    if (overlay) overlay.classList.add("hidden");
    document.body.style.overflow = "auto";
    if (triggerHistoryBack) {
        try {
            if (history.state && history.state.readerOpen) {
                history.back();
            }
        } catch (e) {}
    }
};

window.addEventListener("popstate", (e) => {
    const overlay = document.getElementById("fullscreen-reader-overlay");
    if (overlay && !overlay.classList.contains("hidden")) {
        if (!e.state || !e.state.readerOpen) {
            window.closeFullScreenReader(false);
        }
    }
});

window.shareArticle = function(platform) {
    let url = "";
    if (window.currentActiveArticle) {
        url = getStoryUrl(window.currentActiveArticle);
    }
    if (!url || url === "/" || url === "#") {
        url = window.location.href;
    }
    if (url.startsWith("/")) {
        url = window.location.origin + url;
    }
    const title = document.getElementById("reader-title")?.textContent || document.title || "WUAS Article";
    if (platform === 'whatsapp') {
        window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(title + " " + url)}`, '_blank');
    } else if (platform === 'telegram') {
        window.open(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(title)}`, '_blank');
    } else if (platform === 'facebook') {
        window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`, '_blank');
    } else if (platform === 'instagram') {
        navigator.clipboard.writeText(url).then(() => {
            const label = document.getElementById('share-copy-label');
            if (label) {
                const prev = label.textContent;
                label.textContent = 'Link Copied!';
                setTimeout(() => { label.textContent = prev; }, 2000);
            }
            window.open('https://www.instagram.com/', '_blank');
        }).catch(() => {
            window.open('https://www.instagram.com/', '_blank');
        });
    } else if (platform === 'copy') {
        navigator.clipboard.writeText(url).then(() => {
            const label = document.getElementById('share-copy-label');
            if (label) {
                label.textContent = 'Copied!';
                setTimeout(() => { label.textContent = 'Copy Link'; }, 2000);
            }
        }).catch(() => {
            console.info('Article Link:', url);
        });
    }
};

function formatDate(ts) {
    if (!ts) return "";
    try {
        const d = ts.toDate ? ts.toDate() : new Date(ts);
        return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    } catch { return ""; }
}



/* ═══════════ HELPER: COUNT ARTICLES BELONGING TO A BOOK ═══════════ */
function getBookArticleCount(book, articles) {
    if (typeof countBookChapters === 'function') {
        return countBookChapters(book, articles);
    }
    if (!book || !articles) return 0;
    const bId = (book.id || "").trim();
    const bName = (book.bookName || "").trim();
    const bTitle = (book.title || "").trim();
    return articles.filter(a => {
        if (!a || a.id === book.id || a.type === "BOOK" || a.isBook === true) return false;
        if (bId && a.bookId && a.bookId === bId) return true;
        if (bName && a.bookName && a.bookName === bName) return true;
        if (bTitle && a.bookName && a.bookName === bTitle) return true;
        return false;
    }).length;
}

/* ═══════════ 2. BOOKS CATEGORY PAGE LAYOUT (WUAS Teal • Zero Dates) ═══════════ */
function renderBooksCategoryFeed(container) {
    const bookCovers = getBookCoverItems(allArticles.filter(b => canViewerAccessRecord(b, currentAuthSession.isAdmin)));

    let html = `
    <div class="wuas-section-header wuas-section-header--centered">
        <h1 class="wuas-section-title">Books</h1>
    </div>`;

    if (bookCovers.length === 0) {
        html += `
        <div class="wuas-empty-state">
            <h2 class="wuas-empty-title">No books published yet</h2>
            <p class="wuas-empty-body">New editions will appear here once published.</p>
        </div>`;
        container.innerHTML = html;
        return;
    }

    const hasFree = bookCovers.some(b => {
        const p = Number(b.price);
        return !isBookPremium(b) || !(!isNaN(p) && p > 0);
    });
    const hasPremium = bookCovers.some(b => isBookPremium(b));
    const tagSet = new Set();
    bookCovers.forEach(b => {
        const rawCat = String(b.category || "").trim();
        if (rawCat && !/^books?$/i.test(rawCat) && !/^premium\s+book$/i.test(rawCat)) {
            tagSet.add(formatDisplayPillLabel(rawCat));
        }
    });
    const bookFilters = [
        { key: "__ALL__", label: "All" },
        ...(hasFree ? [{ key: "__FREE__", label: "Free" }] : []),
        ...(hasPremium ? [{ key: "__PREMIUM__", label: "Premium" }] : []),
        ...Array.from(tagSet).map(t => ({ key: `cat:${t.toLowerCase()}`, label: t }))
    ];
    if (!bookFilters.some(f => f.key === booksUiState.activeChip)) {
        booksUiState.activeChip = "__ALL__";
    }

    const filteredBooks = bookCovers.filter(book => {
        if (booksUiState.activeChip === "__ALL__") return true;
        const prem = isBookPremium(book);
        const rawPrice = Number(book.price);
        const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : (prem ? 49 : 0);
        const isFree = !prem || price === 0;
        if (booksUiState.activeChip === "__FREE__") return isFree;
        if (booksUiState.activeChip === "__PREMIUM__") return !isFree;
        if (booksUiState.activeChip.startsWith("cat:")) {
            const target = booksUiState.activeChip.slice(4);
            return String(book.category || "").trim().toLowerCase() === target;
        }
        return true;
    });

    html += `
    <div class="wuas-dars-controls">
        <div class="wuas-cat-chips" role="tablist" aria-label="Filter books">
            ${bookFilters.map(f => `<button type="button" class="wuas-cat-chip${booksUiState.activeChip === f.key ? " is-active" : ""}" data-book-chip="${escapeHtml(f.key)}" role="tab" aria-selected="${booksUiState.activeChip === f.key ? "true" : "false"}">${escapeHtml(f.label)}</button>`).join("")}
        </div>
    </div>`;

    if (filteredBooks.length === 0) {
        html += `<div class="wuas-empty-inline">No books found in this category.</div>`;
    } else {
        html += `
        <div class="wuas-books-grid">
            ${filteredBooks.map((book, index) => {
                const cleanTitle = stripMarkdown(book.title);
                const isPremium = isBookPremium(book);
                const rawPrice = Number(book.price);
                const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : (isPremium ? 49 : 0);
                const isFree = !isPremium || price === 0;
                const bookCoverMarkup = buildCardImageMarkup(book, "w-full h-full object-cover transition-transform duration-500 group-hover:scale-105", cleanTitle, 600, 800, index === 0, "/cover-placeholder.svg");
                const volumeText = String(book.volume || "");
                const issueText = String(book.issue || "");
                const volumeLabel = volumeText
                    ? (volumeText.toLowerCase().includes("vol") ? volumeText : `Volume ${volumeText}`)
                    : "";
                const issueLabel = issueText
                    ? (issueText.toLowerCase().includes("issue") ? issueText : `Issue ${issueText}`)
                    : "";
                const volumeIssueLabel = [volumeLabel, issueLabel].filter(Boolean).map(escapeHtml).join(" · ");

                return `
                <div class="book-glass-card wuas-book-card group cursor-pointer" data-id="${escapeHtml(book.id)}">
                    <div class="nuqtha-img-slot wuas-book-cover">
                        <div class="nuqtha-img-skeleton" data-nuqtha-image-skeleton aria-hidden="true"></div>
                        <span class="wuas-book-access-badge${isFree ? " is-free" : " is-premium"}">
                            ${isFree ? "FREE" : "PREMIUM"}
                        </span>
                        ${bookCoverMarkup}
                    </div>
                    <div class="wuas-book-body">
                        ${buildAdminStatusBadgeHtml(book)}
                        <h2 class="wuas-book-title">${escapeHtml(cleanTitle)}</h2>
                        ${volumeIssueLabel ? `<p class="wuas-book-meta tabular-nums">${volumeIssueLabel}</p>` : ""}
                        ${book.transcription ? `<p class="wuas-book-meta truncate">📝 കേട്ടെഴുത്ത്: ${escapeHtml(book.transcription)}</p>` : ""}
                        <span class="wuas-book-cta${isFree ? " is-free" : " is-premium"}">
                            ${isFree ? "Read Free" : "Buy Now"}
                        </span>
                    </div>
                </div>`;
            }).join("")}
        </div>`;
    }

    container.innerHTML = html;

    container.querySelectorAll("[data-book-chip]").forEach(chip => {
        chip.addEventListener("click", () => {
            booksUiState.activeChip = chip.dataset.bookChip;
            renderBooksCategoryFeed(container);
        });
    });

    if (typeof scanImages === "function") scanImages(container);
}

// ========================================================
// SECTION 3: APP.JS - Load Books Dynamically (Fix Delete Issue)
// ========================================================
export async function loadBooksToFrontend() {
  const container = document.getElementById('booksContainer');
  if (!container) return;

  try {
    const authSession = await getCurrentAuthSession({ waitIfCached: true }).catch(() => ({ isAdmin: false, idToken: "" }));
    const isAdminViewer = Boolean(authSession?.isAdmin && authSession?.idToken);
    const { books } = isAdminViewer
      ? await fetchPublicCollections({ includeRestricted: true, authToken: authSession.idToken, forceRefresh: true })
      : await fetchPublicCollections();
    const visibleBooks = books.filter(b => canViewerAccessRecord(b, isAdminViewer));
    container.innerHTML = "";

    if (visibleBooks.length === 0) {
      container.innerHTML = "<p class='text-gray-500 py-6 text-center text-xs'>No books found.</p>";
      return;
    }

    visibleBooks.forEach((book) => {
      const isPremium = book.type === 'premium' || book.isPremium === true;
      const targetUrl = book.slug ? `/book/${encodeURIComponent(book.slug)}` : `/article.html?id=${encodeURIComponent(book.id)}`;
      const statusBadge = isAdminViewer && !isPubliclyPublished(book) ? buildAdminStatusBadgeHtml(book) : "";

      const card = document.createElement("div");
      card.className = "bg-white dark:bg-[#12141d] p-4 rounded-xl shadow border border-gray-100 dark:border-white/10 flex flex-col justify-between";
      card.innerHTML = `
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-semibold px-2 py-0.5 rounded ${isPremium ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'}">
              ${isPremium ? 'PREMIUM' : 'FREE'}
            </span>
            ${statusBadge}
          </div>
          <h3 class="font-bold text-lg mt-2 text-gray-800 dark:text-white">${escapeHtml(book.title || 'Untitled Book')}</h3>
          <p class="text-sm text-gray-600 dark:text-slate-400">Author: ${escapeHtml(book.author || 'WUAS Press')}</p>
          ${book.transcription ? `<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">📝 കേട്ടെഴുത്ത്: ${escapeHtml(book.transcription)}</p>` : ""}
        </div>
        <a href="${targetUrl}" class="mt-4 bg-[#0369A1] text-white px-3 py-1.5 rounded text-sm hover:opacity-90 transition text-center inline-block font-semibold">
          ${isPremium ? 'Buy Now' : 'Read Free'}
        </a>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.warn("[Books] Dynamic load error:", err);
  }
}
window.loadBooksToFrontend = loadBooksToFrontend;
