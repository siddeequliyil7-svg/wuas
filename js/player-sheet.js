/**
 * WUAS — Accessible In-App YouTube Player Sheet
 * - Supports YouTube videos & playlists via privacy-enhanced youtube-nocookie.com embeds.
 * - Strictly validates URLs via media-utils (no arbitrary iframes).
 * - Full dialog semantics: role="dialog", aria-modal="true", focus trap, Esc/backdrop close, focus restore.
 * - Zero innerHTML injection: builds DOM safely with textContent.
 */

import { parseYouTubeUrl, stripHtmlAndControl } from "./media-utils.js";

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'iframe',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
].join(",");

let activeOverlay = null;
let lastFocusedElement = null;
let keydownHandler = null;

function createSvgIcon(pathD, size = 20) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", pathD);
    svg.appendChild(path);
    return svg;
}

export function closeYouTubePlayerSheet() {
    if (keydownHandler) {
        document.removeEventListener("keydown", keydownHandler, true);
        keydownHandler = null;
    }

    if (activeOverlay) {
        // Detach iframe immediately so playback stops cleanly
        const iframe = activeOverlay.querySelector("iframe");
        if (iframe) {
            iframe.setAttribute("src", "about:blank");
            iframe.remove();
        }
        activeOverlay.remove();
        activeOverlay = null;
    }

    if (typeof document !== "undefined" && document.body) {
        document.body.classList.remove("wuas-player-open");
    }

    if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
        try {
            lastFocusedElement.focus({ preventScroll: true });
        } catch (_) {
            try {
                lastFocusedElement.focus();
            } catch (_) {}
        }
    }
    lastFocusedElement = null;
}

/**
 * Opens an accessible in-app player sheet for a YouTube video or playlist.
 * @param {{ url: string, title?: string, subtitle?: string, triggerEl?: HTMLElement | null }} opts
 * @returns {boolean} true if sheet opened successfully
 */
export function openYouTubePlayerSheet(opts = {}) {
    if (typeof document === "undefined") return false;

    const parsed = parseYouTubeUrl(String(opts.url || ""));
    if (!parsed.valid) {
        return false;
    }

    const triggerEl = opts.triggerEl || document.activeElement || null;
    closeYouTubePlayerSheet();
    lastFocusedElement = triggerEl;

    const safeTitle = stripHtmlAndControl(opts.title, 200, parsed.kind === "playlist" ? "YouTube Playlist" : "YouTube Video");
    const safeSubtitle = stripHtmlAndControl(opts.subtitle, 160, "");

    const overlay = document.createElement("div");
    overlay.className = "wuas-player-overlay";
    overlay.id = "wuas-player-sheet-overlay";

    const dialog = document.createElement("div");
    dialog.className = "wuas-player-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "wuas-player-sheet-title");
    dialog.tabIndex = -1;

    // Header
    const header = document.createElement("div");
    header.className = "wuas-player-header";

    const metaBox = document.createElement("div");
    metaBox.className = "wuas-player-meta";

    const titleEl = document.createElement("h2");
    titleEl.id = "wuas-player-sheet-title";
    titleEl.className = "wuas-player-title";
    titleEl.textContent = safeTitle;
    metaBox.appendChild(titleEl);

    if (safeSubtitle) {
        const subEl = document.createElement("p");
        subEl.className = "wuas-player-subtitle";
        subEl.textContent = safeSubtitle;
        metaBox.appendChild(subEl);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wuas-player-close-btn";
    closeBtn.setAttribute("aria-label", "അടയ്ക്കുക");
    closeBtn.appendChild(createSvgIcon("M18 6 6 18M6 6l12 12", 20));
    closeBtn.addEventListener("click", () => closeYouTubePlayerSheet());

    header.appendChild(metaBox);
    header.appendChild(closeBtn);

    // Responsive 16:9 Embed Frame
    const frameWrap = document.createElement("div");
    frameWrap.className = "wuas-player-frame-wrap";

    const iframe = document.createElement("iframe");
    iframe.className = "wuas-player-iframe";
    iframe.src = parsed.embedUrl;
    iframe.title = safeTitle;
    iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
    iframe.setAttribute("allowfullscreen", "");
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.loading = "eager";
    frameWrap.appendChild(iframe);

    // Footer with external YouTube link + graceful fallback hint
    const footer = document.createElement("div");
    footer.className = "wuas-player-footer";

    const hint = document.createElement("p");
    hint.className = "wuas-player-hint";
    hint.textContent = parsed.kind === "playlist"
        ? "പ്ലേലിസ്റ്റ് ഇവിടെ തുറക്കുന്നില്ലെങ്കിൽ YouTube-ൽ നേരിട്ട് കാണുക."
        : "വീഡിയോ ഇവിടെ പ്ലേ ആകുന്നില്ലെങ്കിൽ YouTube-ൽ തുറക്കുക.";

    const externalLink = document.createElement("a");
    externalLink.className = "wuas-player-yt-btn";
    externalLink.href = parsed.canonicalUrl;
    externalLink.target = "_blank";
    externalLink.rel = "noopener noreferrer";
    externalLink.textContent = "YouTube-ൽ തുറക്കുക";
    externalLink.appendChild(createSvgIcon("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3", 16));

    footer.appendChild(hint);
    footer.appendChild(externalLink);

    dialog.appendChild(header);
    dialog.appendChild(frameWrap);
    dialog.appendChild(footer);
    overlay.appendChild(dialog);

    // Close on backdrop click
    overlay.addEventListener("click", (event) => {
        if (event.target === overlay) {
            closeYouTubePlayerSheet();
        }
    });

    // Keyboard handling: Escape to close + focus trap
    keydownHandler = (event) => {
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeYouTubePlayerSheet();
            return;
        }
        if (event.key === "Tab") {
            const focusable = Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
                (el) => el.offsetParent !== null || el === document.activeElement
            );
            if (focusable.length === 0) {
                event.preventDefault();
                dialog.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    };
    document.addEventListener("keydown", keydownHandler, true);

    document.body.appendChild(overlay);
    document.body.classList.add("wuas-player-open");
    activeOverlay = overlay;

    // Move focus to close button immediately for keyboard & screen-reader users
    requestAnimationFrame(() => {
        try {
            closeBtn.focus({ preventScroll: true });
        } catch (_) {
            closeBtn.focus();
        }
    });

    return true;
}

if (typeof window !== "undefined") {
    window.openYouTubePlayerSheet = openYouTubePlayerSheet;
    window.closeYouTubePlayerSheet = closeYouTubePlayerSheet;
}
