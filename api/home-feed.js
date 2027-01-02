/**
 * NUQTHA — Lean Public Home Feed Endpoint (/api/home-feed)
 * Serves published articles, books, categories, lightweight authors, and settings/meta in 1 request.
 * Zero base64 image payloads or article bodies are sent to the browser:
 * - HTTPS Storage / remote URLs are preserved directly as thumbUrl/imageUrl.
 * - Legacy base64-only documents are rewritten to edge-cacheable /api/image?col=...&id=...&v=... URLs.
 */

import { resolveFirebaseProjectId } from "../js/firebase-project.js";
import { filterPublicCollections } from "../js/public-status.js";

const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(process.env.FIREBASE_PROJECT_ID, process.env.VITE_FIREBASE_PROJECT_ID);
const FIRESTORE_API_KEY = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || "AIzaSyBKLQvflhUINvQk1n4BCW5fsUZiirOeh7k";
const REST_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
const ALLOWED_HOME_COLLECTIONS = new Set(["articles", "books", "authors", "categories"]);

const HOME_FEED_CACHE_TTL_MS = 60 * 1000;
const HOME_FEED_STALE_TTL_MS = 30 * 60 * 1000;
const HOME_FEED_RATE_LIMIT_COOLDOWN_MS = 20 * 1000;
const HOME_FEED_MAX_RETRIES = 2;
const HOME_FEED_RETRY_BASE_MS = 250;
const HOME_FEED_MAX_RETRY_DELAY_MS = 1200;

let cachedHomeFeed = null; // { body, bodyJson, updatedAtMs }
let inFlightHomeFeedPromise = null;
let rateLimitCooldownUntilMs = 0;

export function resetHomeFeedCacheForTests() {
    cachedHomeFeed = null;
    inFlightHomeFeedPromise = null;
    rateLimitCooldownUntilMs = 0;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue) {
    if (!headerValue) return 0;
    const asNum = Number(headerValue);
    if (Number.isFinite(asNum) && asNum > 0) {
        return Math.min(HOME_FEED_MAX_RETRY_DELAY_MS, Math.round(asNum * 1000));
    }
    const asDate = Date.parse(String(headerValue));
    if (Number.isFinite(asDate)) {
        const diff = asDate - Date.now();
        return diff > 0 ? Math.min(HOME_FEED_MAX_RETRY_DELAY_MS, diff) : 0;
    }
    return 0;
}

async function fetchWithRetry(url, init = {}, { maxRetries = HOME_FEED_MAX_RETRIES, baseDelayMs = HOME_FEED_RETRY_BASE_MS } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const res = await fetch(url, init);
            if (res.ok || res.status === 404) return res;
            const isRetryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
            if (!isRetryable || attempt === maxRetries) {
                return res;
            }
            const retryAfterMs = parseRetryAfterMs(res.headers?.get?.("retry-after"));
            const backoffMs = Math.min(
                HOME_FEED_MAX_RETRY_DELAY_MS,
                retryAfterMs || (baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 120))
            );
            await sleep(backoffMs);
        } catch (err) {
            lastError = err;
            if (attempt === maxRetries) throw err;
            const backoffMs = Math.min(
                HOME_FEED_MAX_RETRY_DELAY_MS,
                baseDelayMs * (2 ** attempt) + Math.floor(Math.random() * 120)
            );
            await sleep(backoffMs);
        }
    }
    throw lastError || new Error("Firestore request failed after retries");
}

function createHttpError(message, status) {
    const err = new Error(message);
    err.status = status;
    return err;
}

const HOME_IMAGE_FIELDS = [
    "thumbUrl", "thumbnailUrl", "thumbnail", "thumb",
    "imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto",
    "featuredImage", "image", "photo", "banner", "media", "ogImage"
];

const HOME_SELECT_FIELDS = [
    "title", "author", "authorName", "authorId", "authorPhoto",
    "category", "categoryId", "categorySlug", "status", "type", "isBook", "isChapter",
    "isPremium", "isPaid", "bookType", "price", "priority", "placement", "order", "date",
    "publishDate", "publishedAt", "createdAt", "updatedAt", "slug", "bookSlug", "bookId",
    "parentBookId", "bookName", "bookTitle", "book", "playlistName", "chapterIndex", "volume", "issue",
    "excerpt", "storedExcerpt", "hasCustomExcerpt",
    "visible", "description", "introduction", "intro", "summary", "pages", "color", "tags",
    "chapters", "articleIds", "titleColor", "contentColor",
    "readTime", "accessType", "leadTitle", "featuredTitle", "fontSize",
    ...HOME_IMAGE_FIELDS
];

function decodeValue(value) {
    if (!value || typeof value !== "object") return value;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
    if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
    return value;
}

function decodeFields(fields) {
    return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));
}

function normalizeImageString(val) {
    if (!val) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val === "object") {
        for (const k of ["url", "src", "href", "imageUrl", "thumbUrl", "thumbnailUrl", "coverUrl", "downloadURL"]) {
            if (typeof val[k] === "string" && val[k].trim()) return val[k].trim();
        }
    }
    return "";
}

function isStaticFallbackUrl(url) {
    return /(?:^|\/)(?:cover|article)-placeholder\.svg(?:[?#].*)?$/i.test(String(url || "").trim());
}

function isRemoteHttpUrl(url) {
    return /^(?:https:\/\/|\/(?!\/))/i.test(url) && !isStaticFallbackUrl(url);
}

function isDataImage(url) {
    const s = String(url || "").trim();
    return /^data:image\//i.test(s) || (s.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(s.slice(0, 100)));
}

function toTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === "number" && Number.isFinite(val)) return val;
    const ms = Date.parse(String(val));
    return Number.isFinite(ms) ? ms : 0;
}

function compactExcerpt(doc) {
    const raw = String(doc.excerpt || doc.storedExcerpt || doc.description || doc.introduction || doc.intro || doc.summary || "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/:::highlight[\s\S]*?:::/g, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/[*_`>#]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!raw) return "";
    return raw.length > 200 ? `${raw.slice(0, 197).trim()}…` : raw;
}

function slimRecordForHome(rawDoc, id, collectionName) {
    let remoteFull = "";
    let remoteThumb = "";
    let hasInlineBase64 = false;

    for (const field of ["thumbUrl", "thumbnailUrl", "thumbnail", "thumb"]) {
        const val = normalizeImageString(rawDoc[field]);
        if (!val || isStaticFallbackUrl(val)) continue;
        if (isRemoteHttpUrl(val)) {
            remoteThumb = val;
            break;
        }
        if (isDataImage(val)) hasInlineBase64 = true;
    }

    for (const field of ["imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto", "featuredImage", "image", "photo", "banner", "media", "ogImage"]) {
        const val = normalizeImageString(rawDoc[field]);
        if (!val || isStaticFallbackUrl(val)) continue;
        if (isRemoteHttpUrl(val)) {
            remoteFull = val;
            break;
        }
        if (isDataImage(val)) hasInlineBase64 = true;
    }

    const versionMs = toTimestampMs(rawDoc.updatedAt || rawDoc.publishedAt || rawDoc.createdAt);
    const vSuffix = versionMs > 0 ? `&v=${versionMs}` : "";
    const proxyEndpointUrl = `/api/image?col=${encodeURIComponent(collectionName)}&id=${encodeURIComponent(id)}${vSuffix}`;

    const finalFull = remoteFull || remoteThumb || (hasInlineBase64 ? proxyEndpointUrl : "");
    const finalThumb = remoteThumb || remoteFull || (hasInlineBase64 ? proxyEndpointUrl : "");
    const resolvedStatus = rawDoc.status
        ? String(rawDoc.status).trim().toLowerCase()
        : (rawDoc.visible === false ? "draft" : "published");

    const out = {
        id,
        status: resolvedStatus,
        _imageCollection: collectionName,
        _imageDocId: id,
        _hasAnyImageField: Boolean(finalFull || finalThumb || hasInlineBase64),
        _hasDeferredImage: false
    };

    const copyKeys = [
        "title", "author", "authorName", "authorId",
        "category", "categoryId", "categorySlug", "type", "isBook", "isChapter",
        "isPremium", "isPaid", "bookType", "price", "priority", "placement", "order", "date",
        "publishDate", "publishedAt", "createdAt", "updatedAt", "slug", "bookSlug", "bookId",
        "parentBookId", "bookName", "bookTitle", "book", "playlistName", "chapterIndex",
        "volume", "issue", "visible", "color", "tags", "chapters", "articleIds",
        "titleColor", "contentColor", "readTime", "accessType", "leadTitle", "featuredTitle", "fontSize"
    ];

    for (const key of copyKeys) {
        const val = rawDoc[key];
        if (val !== undefined && val !== null && val !== "") {
            out[key] = val;
        }
    }

    const authorPhoto = normalizeImageString(rawDoc.authorPhoto);
    if (authorPhoto && isRemoteHttpUrl(authorPhoto)) {
        out.authorPhoto = authorPhoto;
    }

    const shortExcerpt = compactExcerpt(rawDoc);
    if (shortExcerpt) out.excerpt = shortExcerpt;

    if (finalFull) out.imageUrl = finalFull;
    if (finalThumb) {
        out.thumbUrl = finalThumb;
        out.thumbnailUrl = finalThumb;
    }

    return out;
}

async function runHomeCollectionQuery(collectionName, publishedOnly = true) {
    if (!ALLOWED_HOME_COLLECTIONS.has(collectionName) || (collectionName !== "articles" && collectionName !== "books")) {
        throw new Error(`Disallowed collection access: ${collectionName}`);
    }
    const structuredQuery = {
        from: [{ collectionId: collectionName }],
        select: { fields: HOME_SELECT_FIELDS.map(fieldPath => ({ fieldPath })) },
        ...(publishedOnly ? {
            where: {
                fieldFilter: {
                    field: { fieldPath: "status" },
                    op: "IN",
                    value: {
                        arrayValue: {
                            values: [
                                { stringValue: "published" },
                                { stringValue: "approved" },
                                { stringValue: "public" }
                            ]
                        }
                    }
                }
            }
        } : {}),
        limit: 1000
    };

    const res = await fetchWithRetry(`${REST_BASE}:runQuery?key=${encodeURIComponent(FIRESTORE_API_KEY)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ structuredQuery })
    });
    if (!res.ok) {
        throw createHttpError(`Firestore query failed (${res.status}) for ${collectionName}`, res.status);
    }
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
        .map(row => row?.document)
        .filter(Boolean)
        .map(doc => slimRecordForHome(decodeFields(doc.fields || {}), doc.name.split("/").pop(), collectionName))
        .filter(item => (item.status === "published" || item.status === "approved" || item.status === "public") && item.visible !== false);
}

async function fetchMetaDoc() {
    try {
        const res = await fetchWithRetry(`${REST_BASE}/settings/meta?key=${encodeURIComponent(FIRESTORE_API_KEY)}`, {}, { maxRetries: 1 });
        if (res.status === 404) return { articlesVersion: 0, versionTs: 0, metaUpdatedAtMs: 0, exists: false };
        if (!res.ok) return null;
        const json = await res.json();
        const fields = decodeFields(json.fields || {});
        const articlesVersion = Number(fields.articlesVersion) || 0;
        const versionTs = Number(fields.versionTs) || 0;
        const metaUpdatedAtMs = toTimestampMs(fields.updatedAt) || versionTs || 0;
        return { articlesVersion, versionTs, metaUpdatedAtMs, exists: true };
    } catch (_) {
        return null;
    }
}

async function fetchCategoriesList() {
    if (!ALLOWED_HOME_COLLECTIONS.has("categories")) return null;
    try {
        const res = await fetchWithRetry(`${REST_BASE}/categories?pageSize=200&key=${encodeURIComponent(FIRESTORE_API_KEY)}`, {}, { maxRetries: 1 });
        if (!res.ok) return null;
        const json = await res.json();
        return (json.documents || []).map(doc => {
            const id = doc.name.split("/").pop();
            const f = decodeFields(doc.fields || {});
            const rawStatus = f.status !== undefined && f.status !== null ? String(f.status).trim().toLowerCase() : "";
            if ((rawStatus && rawStatus !== "published" && rawStatus !== "approved" && rawStatus !== "public") || f.visible === false) {
                return null;
            }
            return {
                id,
                name: typeof f.name === "string" ? f.name : "",
                slug: typeof f.slug === "string" ? f.slug : id,
                order: Number.isFinite(Number(f.order)) ? Number(f.order) : 0,
                visible: f.visible !== false
            };
        }).filter(Boolean);
    } catch (_) {
        return null;
    }
}

async function fetchAuthorsLean() {
    if (!ALLOWED_HOME_COLLECTIONS.has("authors")) return null;
    try {
        const res = await fetchWithRetry(`${REST_BASE}/authors?pageSize=100&key=${encodeURIComponent(FIRESTORE_API_KEY)}`, {}, { maxRetries: 1 });
        if (!res.ok) return null;
        const json = await res.json();
        return (json.documents || []).map(doc => {
            const id = doc.name.split("/").pop();
            const f = decodeFields(doc.fields || {});
            const rawStatus = f.status !== undefined && f.status !== null ? String(f.status).trim().toLowerCase() : "";
            if ((rawStatus && rawStatus !== "published" && rawStatus !== "approved" && rawStatus !== "public") || f.visible === false) {
                return null;
            }
            const photoUrl = normalizeImageString(f.photoUrl);
            return {
                id,
                name: f.name || id.replace(/-/g, " "),
                role: f.role || "",
                slug: f.slug || id,
                bio: f.bio || "",
                photoUrl: isRemoteHttpUrl(photoUrl) ? photoUrl : ""
            };
        }).filter(Boolean);
    } catch (_) {
        return null;
    }
}

function sendJson(res, statusCode, bodyJson, cacheControl, retryAfterSeconds = 0) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", cacheControl);
    if (retryAfterSeconds > 0) {
        res.setHeader("Retry-After", String(retryAfterSeconds));
    }
    return res.status(statusCode).send(bodyJson);
}

async function loadHomeFeedFresh() {
    const nowMs = Date.now();
    const staleBody = cachedHomeFeed && (nowMs - cachedHomeFeed.updatedAtMs) <= HOME_FEED_STALE_TTL_MS
        ? cachedHomeFeed.body
        : null;

    const [articlesOutcome, booksOutcome, metaOutcome, categoriesOutcome, authorsOutcome] = await Promise.allSettled([
        runHomeCollectionQuery("articles", true),
        runHomeCollectionQuery("books", true),
        fetchMetaDoc(),
        fetchCategoriesList(),
        fetchAuthorsLean()
    ]);

    const articlesFailed = articlesOutcome.status === "rejected";
    const booksFailed = booksOutcome.status === "rejected";
    const sawRateLimit =
        (articlesFailed && articlesOutcome.reason?.status === 429) ||
        (booksFailed && booksOutcome.reason?.status === 429);

    if (sawRateLimit) {
        rateLimitCooldownUntilMs = Date.now() + HOME_FEED_RATE_LIMIT_COOLDOWN_MS;
    }

    const failedLabels = [];
    if (articlesFailed) failedLabels.push(`articles:${articlesOutcome.reason?.status || "err"}`);
    if (booksFailed) failedLabels.push(`books:${booksOutcome.reason?.status || "err"}`);
    if (failedLabels.length > 0) {
        console.warn("[api/home-feed] Partial/upstream query issue:", failedLabels.join(", "));
    }

    // Both core collections failed — reuse stale cache or return safe fallback JSON without throwing 502 storms
    if (articlesFailed && booksFailed) {
        if (staleBody) {
            const degradedBody = {
                ...staleBody,
                stale: true,
                degraded: true,
                retryAfterSeconds: Math.round(HOME_FEED_RATE_LIMIT_COOLDOWN_MS / 1000)
            };
            return {
                bodyJson: JSON.stringify(degradedBody),
                cacheControl: "public, max-age=15, s-maxage=30, stale-while-revalidate=120",
                retryAfterSeconds: sawRateLimit ? Math.round(HOME_FEED_RATE_LIMIT_COOLDOWN_MS / 1000) : 0
            };
        }
        const fallbackBody = {
            articles: [],
            books: [],
            categories: (categoriesOutcome.status === "fulfilled" && Array.isArray(categoriesOutcome.value)) ? categoriesOutcome.value : [],
            authors: (authorsOutcome.status === "fulfilled" && Array.isArray(authorsOutcome.value)) ? authorsOutcome.value : [],
            hasFirestoreContent: false,
            articlesLive: false,
            booksLive: false,
            metaVersion: (metaOutcome.status === "fulfilled" && metaOutcome.value?.articlesVersion) || 0,
            versionTs: (metaOutcome.status === "fulfilled" && metaOutcome.value?.versionTs) || 0,
            metaUpdatedAtMs: (metaOutcome.status === "fulfilled" && metaOutcome.value?.metaUpdatedAtMs) || 0,
            maxUpdatedAtMs: 0,
            degraded: true,
            error: sawRateLimit ? "rate_limited" : "upstream_unavailable",
            retryAfterSeconds: Math.round(HOME_FEED_RATE_LIMIT_COOLDOWN_MS / 1000)
        };
        return {
            bodyJson: JSON.stringify(fallbackBody),
            cacheControl: "public, max-age=10, s-maxage=15, stale-while-revalidate=60",
            retryAfterSeconds: sawRateLimit ? Math.round(HOME_FEED_RATE_LIMIT_COOLDOWN_MS / 1000) : 0
        };
    }

    const rawArticles = articlesFailed
        ? (staleBody?.articles || [])
        : articlesOutcome.value;
    const rawBooks = booksFailed
        ? (staleBody?.books || [])
        : booksOutcome.value;
    const meta = metaOutcome.status === "fulfilled" ? metaOutcome.value : null;
    const categories = (categoriesOutcome.status === "fulfilled" && Array.isArray(categoriesOutcome.value))
        ? categoriesOutcome.value
        : (staleBody?.categories || []);
    const authors = (authorsOutcome.status === "fulfilled" && Array.isArray(authorsOutcome.value))
        ? authorsOutcome.value
        : (staleBody?.authors || []);

    const filtered = filterPublicCollections(rawArticles, rawBooks);
    const maxUpdatedAtMs = filtered.articles
        .concat(filtered.books)
        .reduce((max, item) => Math.max(max, toTimestampMs(item.updatedAt || item.publishedAt || item.createdAt)), 0);

    const isPartial = articlesFailed || booksFailed;
    const body = {
        articles: filtered.articles,
        books: filtered.books,
        categories,
        authors,
        hasFirestoreContent: filtered.articles.length > 0 || filtered.books.length > 0,
        articlesLive: !articlesFailed && filtered.articles.length > 0,
        booksLive: !booksFailed && filtered.books.length > 0,
        metaVersion: meta?.articlesVersion ?? staleBody?.metaVersion ?? 0,
        versionTs: meta?.versionTs ?? staleBody?.versionTs ?? 0,
        metaUpdatedAtMs: meta?.metaUpdatedAtMs ?? staleBody?.metaUpdatedAtMs ?? 0,
        maxUpdatedAtMs,
        ...(isPartial ? { degraded: true, stale: true } : {})
    };
    const bodyJson = JSON.stringify(body);

    // Only replace full cache when both core collections returned cleanly
    if (!isPartial) {
        cachedHomeFeed = { body, bodyJson, updatedAtMs: Date.now() };
    } else if (!cachedHomeFeed && (filtered.articles.length > 0 || filtered.books.length > 0)) {
        cachedHomeFeed = { body, bodyJson, updatedAtMs: Date.now() - HOME_FEED_CACHE_TTL_MS };
    }

    return {
        bodyJson,
        cacheControl: isPartial
            ? "public, max-age=15, s-maxage=30, stale-while-revalidate=120"
            : "public, max-age=30, s-maxage=60, stale-while-revalidate=300",
        retryAfterSeconds: 0
    };
}

export default async function handler(req, res) {
    try {
        const nowMs = Date.now();
        const isFresh = cachedHomeFeed && (nowMs - cachedHomeFeed.updatedAtMs) < HOME_FEED_CACHE_TTL_MS;
        if (isFresh) {
            return sendJson(res, 200, cachedHomeFeed.bodyJson, "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
        }

        // During 429 cooldown, serve stale cache (or safe fallback) instead of hammering Firestore again
        if (nowMs < rateLimitCooldownUntilMs) {
            const retryAfterSeconds = Math.max(1, Math.ceil((rateLimitCooldownUntilMs - nowMs) / 1000));
            if (cachedHomeFeed && (nowMs - cachedHomeFeed.updatedAtMs) <= HOME_FEED_STALE_TTL_MS) {
                return sendJson(
                    res,
                    200,
                    JSON.stringify({ ...cachedHomeFeed.body, stale: true, degraded: true, retryAfterSeconds }),
                    "public, max-age=15, s-maxage=30, stale-while-revalidate=120",
                    retryAfterSeconds
                );
            }
            return sendJson(
                res,
                200,
                JSON.stringify({
                    articles: [],
                    books: [],
                    categories: [],
                    authors: [],
                    hasFirestoreContent: false,
                    articlesLive: false,
                    booksLive: false,
                    metaVersion: 0,
                    versionTs: 0,
                    metaUpdatedAtMs: 0,
                    maxUpdatedAtMs: 0,
                    degraded: true,
                    error: "rate_limited",
                    retryAfterSeconds
                }),
                "public, max-age=10, s-maxage=15, stale-while-revalidate=60",
                retryAfterSeconds
            );
        }

        if (!inFlightHomeFeedPromise) {
            inFlightHomeFeedPromise = loadHomeFeedFresh().finally(() => {
                inFlightHomeFeedPromise = null;
            });
        }

        const result = await inFlightHomeFeedPromise;
        return sendJson(res, 200, result.bodyJson, result.cacheControl, result.retryAfterSeconds);
    } catch (error) {
        console.warn("[api/home-feed] Unexpected failure, serving safe fallback:", error?.message || error);
        if (cachedHomeFeed) {
            return sendJson(
                res,
                200,
                JSON.stringify({ ...cachedHomeFeed.body, stale: true, degraded: true }),
                "public, max-age=15, s-maxage=30, stale-while-revalidate=120"
            );
        }
        return sendJson(
            res,
            200,
            JSON.stringify({
                articles: [],
                books: [],
                categories: [],
                authors: [],
                hasFirestoreContent: false,
                articlesLive: false,
                booksLive: false,
                degraded: true,
                error: "upstream_unavailable"
            }),
            "public, max-age=10, s-maxage=15"
        );
    }
}

