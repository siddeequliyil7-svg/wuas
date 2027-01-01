"use strict";

/**
 * NUQTHA UI-Safe Error Boundary & Module Initializer
 * Prevents single-point-of-failure crashes across scripts.
 */

function dismissSkeletonForFallback() {
    try {
        document.documentElement.classList.add("initial-loaded");
        const skeleton = document.getElementById("nuqtha-initial-skeleton");
        if (skeleton) {
            skeleton.style.opacity = "0";
            skeleton.style.pointerEvents = "none";
            setTimeout(() => {
                try { skeleton.remove(); } catch (_) {}
            }, 200);
        }
    } catch (_) {}
}

export function renderAppErrorFallback(target, error, context = "view") {
    try {
        const container = target || (typeof document !== "undefined" ? document.getElementById("feed-container") : null);
        if (!container) return false;
        dismissSkeletonForFallback();
        const message = error ? (error.message || String(error)) : "Unexpected error";
        console.error(`[WUAS ErrorBoundary] Failed to render ${context}:`, error || message);
        if (container.querySelector("[data-wuas-error-boundary='true']")) return true;

        container.innerHTML = "";
        const card = document.createElement("div");
        card.setAttribute("data-wuas-error-boundary", "true");
        card.setAttribute("role", "alert");
        card.className = "max-w-md mx-auto my-12 px-6 py-8 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#13232B] text-center shadow-sm";

        const title = document.createElement("h2");
        title.className = "text-lg font-bold text-[#0F172A] dark:text-white mb-2";
        title.textContent = "Couldn't load this section";

        const body = document.createElement("p");
        body.className = "text-sm text-slate-600 dark:text-slate-300 mb-5 leading-relaxed";
        body.textContent = "A temporary issue prevented this view from displaying. Tap reload to try again.";

        const actions = document.createElement("div");
        actions.className = "flex items-center justify-center gap-3";

        const reloadBtn = document.createElement("button");
        reloadBtn.type = "button";
        reloadBtn.className = "min-h-[44px] px-5 py-2.5 rounded-xl bg-[#0B6E8A] hover:bg-[#095a72] text-white text-sm font-semibold transition cursor-pointer";
        reloadBtn.textContent = "Reload page";
        reloadBtn.addEventListener("click", () => {
            try { window.location.reload(); } catch (_) {}
        });

        actions.appendChild(reloadBtn);
        card.appendChild(title);
        card.appendChild(body);
        card.appendChild(actions);
        container.appendChild(card);
        return true;
    } catch (_) {
        return false;
    }
}

function maybeShowBlankScreenFallback(error, context) {
    try {
        if (typeof document === "undefined") return;
        const container = document.getElementById("feed-container");
        if (container && container.children.length === 0) {
            renderAppErrorFallback(container, error, context);
        }
    } catch (_) {}
}

window.onerror = function (message, source, lineno, colno, error) {
    console.error("[NUQTHA UI-Safe] Unhandled Error:", {
        message,
        source,
        lineno,
        colno,
        error: error ? error.stack || error.message : null
    });
    maybeShowBlankScreenFallback(error || new Error(String(message || "Runtime error")), "page");
    return false;
};

window.addEventListener("unhandledrejection", function (event) {
    console.error("[NUQTHA UI-Safe] Unhandled Promise Rejection:", {
        reason: event.reason ? (event.reason.stack || event.reason.message || event.reason) : "Unknown rejection"
    });
    maybeShowBlankScreenFallback(event.reason, "async task");
});

export function safeInit(name, fn) {
    try {
        if (typeof fn === "function") {
            return fn();
        }
    } catch (err) {
        console.error(`[NUQTHA UI-Safe] ${name} failed:`, err ? (err.message || err) : "Unknown error");
    }
}

export function runWithErrorBoundary(name, fn, targetEl = null) {
    try {
        if (typeof fn === "function") {
            return fn();
        }
    } catch (err) {
        console.error(`[WUAS ErrorBoundary] ${name} failed:`, err ? (err.stack || err.message || err) : "Unknown error");
        renderAppErrorFallback(targetEl, err, name);
    }
    return false;
}

/**
 * Detects if an error is a Storage QuotaExceededError across browsers & engines:
 * - Chrome/Edge: QuotaExceededError (code 22)
 * - Firefox: NS_ERROR_DOM_QUOTA_REACHED (code 1014)
 * - Safari / WebKit: QuotaExceededError (code 22, number -2147024882)
 * - Mobile private browsing restrictions
 */
export function isQuotaExceededError(err) {
    if (!err) return false;
    return (
        err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 ||
        err.code === 1014 ||
        (typeof err.message === 'string' && err.message.toLowerCase().includes('quota'))
    );
}

/**
 * Clears old, volatile, or non-essential cache items from storage.
 */
export function clearVolatileStorage(storage = window.localStorage) {
    if (!storage) return;
    try {
        const protectedKeys = new Set([
            "nuqtha_cached_articles_v16",
            "nuqtha_cached_articles_v16:savedAt",
            "nuqtha_public_collections_v1",
            "nuqtha_public_collections_v1:savedAt",
            "nuqtha_slug_id_map_v1",
            "nuqtha_cached_authors",
            "nuqtha_home_warm_v1"
        ]);
        const keysToRemove = [];
        for (let i = 0; i < storage.length; i++) {
            const k = storage.key(i);
            if (!k || protectedKeys.has(k)) continue;
            // Clean up temporary caches, individual article doc caches, and stale book caches
            if (
                k.startsWith("nuqtha_cache_") ||
                k.startsWith("nuqtha_cached_") ||
                k.startsWith("nuqtha_article_doc_") ||
                k.startsWith("nuqtha_resolved_img_") ||
                k.startsWith("nuqtha_book_") ||
                k.startsWith("cache_") ||
                k.includes("_cache") ||
                k === "nuqtha_more_menu"
            ) {
                keysToRemove.push(k);
            }
        }
        keysToRemove.forEach(k => {
            try { storage.removeItem(k); } catch (_) {}
        });

        // Also prune reading history if it has grown excessively large
        try {
            const readKey = "nuqtha_read_articles";
            const readRaw = storage.getItem(readKey);
            if (readRaw) {
                const readList = JSON.parse(readRaw);
                if (Array.isArray(readList) && readList.length > 50) {
                    storage.setItem(readKey, JSON.stringify(readList.slice(-50)));
                }
            }
        } catch (_) {}
    } catch (e) {
        console.warn("[NUQTHA UI-Safe] Cache cleanup encountered an error:", e);
    }
}

/**
 * Safely writes to localStorage with automatic QuotaExceededError recovery:
 * 1. Tries localStorage.setItem.
 * 2. On QuotaExceededError: clears old/volatile caches and retries.
 * 3. If still full: falls back to sessionStorage.
 * 4. If sessionStorage also fails: gracefully bypasses persistence without throwing.
 */
export function safeSetLocalStorage(key, value) {
    try {
        window.localStorage.setItem(key, value);
        return true;
    } catch (err) {
        if (isQuotaExceededError(err)) {
            console.warn(`[NUQTHA UI-Safe] QuotaExceededError writing "${key}". Cleaning caches...`);
            try {
                clearVolatileStorage(window.localStorage);
                window.localStorage.setItem(key, value);
                return true;
            } catch (retryErr) {
                console.warn(`[NUQTHA UI-Safe] localStorage full after cleanup. Falling back to sessionStorage for "${key}".`);
            }
        }
        // Fall back to sessionStorage
        try {
            window.sessionStorage.setItem(key, value);
            return true;
        } catch (sessErr) {
            console.warn(`[NUQTHA UI-Safe] Storage persistence bypassed for "${key}".`);
            return false;
        }
    }
}

/**
 * Safely retrieves an item from localStorage with fallback to sessionStorage.
 */
export function safeGetLocalStorage(key) {
    try {
        const val = window.localStorage.getItem(key);
        if (val !== null) return val;
    } catch (_) {}
    try {
        return window.sessionStorage.getItem(key);
    } catch (_) {
        return null;
    }
}

/**
 * Safely writes to sessionStorage with cache clearing and graceful bypass.
 */
export function safeSetSessionStorage(key, value) {
    try {
        window.sessionStorage.setItem(key, value);
        return true;
    } catch (err) {
        try {
            clearVolatileStorage(window.sessionStorage);
            window.sessionStorage.setItem(key, value);
            return true;
        } catch (_) {
            console.warn(`[NUQTHA UI-Safe] sessionStorage persistence bypassed for "${key}".`);
            return false;
        }
    }
}

// Global immunity: Wrap Storage.prototype.setItem so all legacy / third-party / direct calls never crash
(function applyStoragePrototypeGuard() {
    if (typeof window === "undefined" || !window.Storage || !Storage.prototype) return;
    try {
        const originalSetItem = Storage.prototype.setItem;
        const originalRemoveItem = Storage.prototype.removeItem;
        const quotaBypassedKeys = new WeakMap();
        Storage.prototype.setItem = function (key, value) {
            const storageKey = String(key);
            const bypassedKeys = quotaBypassedKeys.get(this);
            if (bypassedKeys?.has(storageKey)) return;
            try {
                originalSetItem.call(this, key, value);
            } catch (err) {
                if (isQuotaExceededError(err)) {
                    console.warn(`[NUQTHA Storage Guard] Quota exceeded on "${storageKey}". Attempting cache recovery.`);
                    try {
                        clearVolatileStorage(this);
                        originalSetItem.call(this, key, value);
                        return;
                    } catch (retryErr) {
                        if (this === window.localStorage) {
                            try {
                                window.sessionStorage.setItem(key, value);
                                return;
                            } catch (_) {}
                        }
                        let blocked = quotaBypassedKeys.get(this);
                        if (!blocked) {
                            blocked = new Set();
                            quotaBypassedKeys.set(this, blocked);
                        }
                        blocked.add(storageKey);
                        console.warn(`[NUQTHA Storage Guard] Skipping future cache writes for "${storageKey}" in this tab.`);
                        return;
                    }
                }
                // If it's another storage error (e.g. security error in sandboxed environment), fallback or ignore
                try {
                    if (this === window.localStorage) {
                        window.sessionStorage.setItem(key, value);
                    }
                } catch (_) {}
            }
        };
        Storage.prototype.removeItem = function (key) {
            const result = originalRemoveItem.call(this, key);
            quotaBypassedKeys.get(this)?.delete(String(key));
            return result;
        };
    } catch (e) {
        console.warn("[NUQTHA UI-Safe] Could not patch Storage.prototype.setItem:", e);
    }
})();

// Also expose globally on window for inline / non-module scripts
if (typeof window !== "undefined") {
    window.safeInit = safeInit;
    window.runWithErrorBoundary = runWithErrorBoundary;
    window.renderAppErrorFallback = renderAppErrorFallback;
    window.isQuotaExceededError = isQuotaExceededError;
    window.clearVolatileStorage = clearVolatileStorage;
    window.safeSetLocalStorage = safeSetLocalStorage;
    window.safeGetLocalStorage = safeGetLocalStorage;
    window.safeSetSessionStorage = safeSetSessionStorage;
}
