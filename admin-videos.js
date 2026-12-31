/**
 * WUAS — Admin Panel Manager for Videos (`video_items` collection)
 *
 * Features:
 * - Add/Edit single YouTube video or playlist with authenticated /api/youtube-meta preview.
 * - Bulk add links (one per line, optional `title | link`) with per-line success/failure report.
 * - Reorder via Move Up / Move Down buttons (44px touch targets, atomic writeBatch).
 * - Publish/Unpublish toggle, Delete with confirmation, search & status filter.
 * - Strict HTTPS-only validation, HTML stripping, duplicate videoId detection.
 */

import { collection, db, doc, serverTimestamp, writeBatch } from "./firebase-config.js";
import { addDoc, deleteDoc, getAdminWriteErrorMessage, updateDoc } from "./js/admin-write-guard.js";
import { assertApprovedAdmin } from "./js/admin-actions.js";
import {
    VIDEO_ITEMS_COLLECTION,
    clearVideosCache,
    fetchVideos,
    sortVideoItems
} from "./js/videos-store.js";
import {
    MAX_MEDIA_CHANNEL_LEN,
    MAX_MEDIA_DURATION_LEN,
    MAX_MEDIA_TITLE_LEN,
    isSafeYouTubeThumbUrl,
    parseBulkMediaLines,
    parseYouTubeUrl,
    stripHtmlAndControl
} from "./js/media-utils.js";

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[ch]);
}

async function fetchYouTubeMetaAdmin(url) {
    const adminUser = await assertApprovedAdmin();
    const idToken = await adminUser.getIdToken();
    const res = await fetch("/api/youtube-meta", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ url })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(data?.error || `Metadata fetch failed (${res.status})`);
    }
    return data;
}

export async function initVideosAdmin(root) {
    if (!root || root.dataset.videosInitialized === "true") return;
    root.dataset.videosInitialized = "true";

    let items = [];
    let editingId = "";
    let filterStatus = "all";
    let searchTerm = "";
    let fetchedMeta = null;

    root.innerHTML = `
        <div class="space-y-6">
            <header class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                <div class="flex items-center gap-3">
                    <div class="w-11 h-11 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center shrink-0" aria-hidden="true">
                        <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.5" width="19" height="15" rx="3.5"/><path d="m10 9.5 5 2.5-5 2.5v-5Z" fill="currentColor" stroke="none"/></svg>
                    </div>
                    <div>
                        <h2 class="text-xl font-black text-[#0F172A] dark:text-white">Videos Manager</h2>
                        <p class="text-xs text-slate-500 dark:text-slate-400">Add YouTube videos &amp; playlists. Set manual Order (1, 2, 3…) to keep series parts in sequence.</p>
                    </div>
                </div>
                <div class="flex items-center gap-2">
                    <span id="videos-admin-count" class="px-3 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold tabular-nums">0 Videos</span>
                    <a href="index.html#videos" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-200 dark:border-white/15 text-xs font-bold text-[#0B6E8A] dark:text-sky-300 inline-flex items-center gap-1.5 hover:border-[#0B6E8A]">
                        <span>Preview</span>
                    </a>
                </div>
            </header>

            <div id="videos-admin-status" class="hidden rounded-2xl px-4 py-3 text-xs font-bold" role="status" aria-live="polite"></div>

            <!-- Single Video Form -->
            <form id="video-single-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                <div id="video-edit-banner" class="hidden p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                    <span>Editing video: <strong id="video-edit-title-label"></strong></span>
                    <button type="button" id="video-cancel-edit" class="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-rose-700 hover:bg-rose-50 cursor-pointer">Cancel Edit</button>
                </div>

                <div class="flex items-center justify-between gap-3 flex-wrap">
                    <h3 id="video-form-heading" class="text-sm font-black text-[#0F172A] dark:text-white">Add Video</h3>
                    <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                        <span>Status:</span>
                        <select id="video-status" class="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                            <option value="published">Published</option>
                            <option value="draft">Draft</option>
                        </select>
                    </label>
                </div>

                <div class="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-end">
                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 flex-1">
                        <span>YouTube URL (https://) *</span>
                        <input type="url" id="video-url-input" placeholder="https://www.youtube.com/watch?v=... or https://youtu.be/..." required class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0B6E8A] outline-none">
                    </label>
                    <button type="button" id="video-fetch-meta-btn" class="min-h-[44px] px-4 rounded-xl bg-[#0B6E8A] hover:bg-[#08556B] text-white text-xs font-bold cursor-pointer shrink-0">
                        Fetch Details
                    </button>
                </div>

                <!-- Live Preview Card -->
                <div id="video-preview-card" class="hidden flex flex-col sm:flex-row gap-3 p-3 rounded-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/10">
                    <div class="w-full sm:w-44 aspect-video rounded-xl overflow-hidden bg-slate-900 shrink-0 relative">
                        <img id="video-preview-thumb" src="" alt="Preview" class="w-full h-full object-cover" referrerpolicy="no-referrer">
                    </div>
                    <div class="min-w-0 flex-1 flex flex-col justify-center gap-1">
                        <span id="video-preview-kind" class="text-[10px] font-bold uppercase tracking-wider text-red-600">YouTube Video</span>
                        <p id="video-preview-title" class="text-sm font-bold text-[#0F172A] dark:text-white line-clamp-2"></p>
                        <p id="video-preview-channel" class="text-xs text-slate-500"></p>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                        <span>Title *</span>
                        <input type="text" id="video-title-input" maxlength="${MAX_MEDIA_TITLE_LEN}" required placeholder="Video title" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white focus:border-[#0B6E8A] outline-none">
                    </label>
                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Category / Channel (Filter Pill)</span>
                        <input type="text" id="video-channel-input" list="video-topic-suggestions" maxlength="${MAX_MEDIA_CHANNEL_LEN}" placeholder="e.g. Study, Islamic History, Speaker" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0B6E8A] outline-none">
                        <datalist id="video-topic-suggestions"></datalist>
                    </label>
                    <div class="grid grid-cols-2 gap-3">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Duration (Optional)</span>
                            <input type="text" id="video-duration-input" maxlength="${MAX_MEDIA_DURATION_LEN}" placeholder="12:45" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white tabular-nums focus:border-[#0B6E8A] outline-none">
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Order</span>
                            <input type="number" id="video-order-input" min="0" step="1" placeholder="1" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold text-[#0F172A] dark:text-white tabular-nums focus:border-[#0B6E8A] outline-none">
                        </label>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-3 pt-1">
                    <button type="submit" id="video-save-btn" class="min-h-[44px] px-6 rounded-xl bg-[#0F172A] hover:bg-[#0B6E8A] text-white text-xs font-bold cursor-pointer">
                        Save Video
                    </button>
                    <button type="button" id="video-reset-btn" class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-300 dark:border-white/15 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                        Clear
                    </button>
                </div>
            </form>

            <!-- Bulk Add Section -->
            <details class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 space-y-3">
                <summary class="text-sm font-black text-[#0F172A] dark:text-white cursor-pointer select-none">Bulk Add YouTube Links (one per line)</summary>
                <div class="space-y-3 pt-3">
                    <p class="text-xs text-slate-500">Paste one HTTPS YouTube link per line, or use <code>Custom Title | https://youtu.be/...</code>.</p>
                    <textarea id="video-bulk-textarea" rows="5" placeholder="https://www.youtube.com/watch?v=...&#10;My Lecture Title | https://youtu.be/..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-mono text-[#0F172A] dark:text-white focus:border-[#0B6E8A] outline-none"></textarea>
                    <div class="flex flex-wrap items-center gap-3">
                        <select id="video-bulk-status" class="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                            <option value="published">Save as Published</option>
                            <option value="draft">Save as Draft</option>
                        </select>
                        <button type="button" id="video-bulk-submit-btn" class="min-h-[44px] px-5 rounded-xl bg-[#0B6E8A] hover:bg-[#08556B] text-white text-xs font-bold cursor-pointer">
                            Import Links
                        </button>
                    </div>
                    <div id="video-bulk-report" class="hidden space-y-1 text-xs rounded-2xl border border-slate-200 bg-white dark:bg-[#0F172A] p-3 max-h-56 overflow-y-auto"></div>
                </div>
            </details>

            <!-- Search & Filter Bar -->
            <div class="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                <input type="search" id="videos-admin-search" placeholder="Search videos..." class="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0B6E8A] outline-none">
                <select id="videos-admin-filter" class="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                    <option value="all">All Statuses</option>
                    <option value="published">Published Only</option>
                    <option value="draft">Drafts Only</option>
                </select>
            </div>

            <div id="videos-sort-preview" class="hidden rounded-2xl bg-sky-50/70 dark:bg-white/5 border border-sky-200/80 dark:border-white/10 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-200"></div>

            <!-- List -->
            <div id="videos-admin-list" class="space-y-3"></div>
        </div>
    `;

    const statusEl = root.querySelector("#videos-admin-status");
    const countEl = root.querySelector("#videos-admin-count");
    const formEl = root.querySelector("#video-single-form");
    const editBanner = root.querySelector("#video-edit-banner");
    const editLabel = root.querySelector("#video-edit-title-label");
    const formHeading = root.querySelector("#video-form-heading");
    const urlInput = root.querySelector("#video-url-input");
    const fetchBtn = root.querySelector("#video-fetch-meta-btn");
    const titleInput = root.querySelector("#video-title-input");
    const channelInput = root.querySelector("#video-channel-input");
    const durationInput = root.querySelector("#video-duration-input");
    const orderInput = root.querySelector("#video-order-input");
    const statusSelect = root.querySelector("#video-status");
    const saveBtn = root.querySelector("#video-save-btn");
    const previewCard = root.querySelector("#video-preview-card");
    const previewThumb = root.querySelector("#video-preview-thumb");
    const previewKind = root.querySelector("#video-preview-kind");
    const previewTitle = root.querySelector("#video-preview-title");
    const previewChannel = root.querySelector("#video-preview-channel");
    const listEl = root.querySelector("#videos-admin-list");
    const sortPreviewEl = root.querySelector("#videos-sort-preview");
    const topicSuggestionsEl = root.querySelector("#video-topic-suggestions");
    const searchInput = root.querySelector("#videos-admin-search");
    const filterSelect = root.querySelector("#videos-admin-filter");

    function showStatus(msg, type = "info") {
        statusEl.textContent = msg;
        statusEl.className = `rounded-2xl px-4 py-3 text-xs font-bold ${
            type === "success"
                ? "bg-emerald-50 text-emerald-900 border border-emerald-200"
                : type === "error"
                    ? "bg-rose-50 text-rose-900 border border-rose-200"
                    : "bg-sky-50 text-sky-900 border border-sky-200"
        }`;
    }

    function updateBadge() {
        countEl.textContent = `${items.length} Video${items.length === 1 ? "" : "s"}`;
        const badge = document.getElementById("tab-videos-badge");
        if (badge) badge.textContent = String(items.length);
    }

    async function refreshTopicSuggestions() {
        if (!topicSuggestionsEl) return;
        const values = new Set();
        items.forEach((v) => {
            const ch = String(v.channel || "").trim();
            if (ch) values.add(ch);
        });
        try {
            const mod = await import("./js/category-store.js");
            const cats = await mod.getCategories({ forceRefresh: false });
            (cats || []).forEach((c) => {
                if (c?.name && !/book/i.test(c.name)) values.add(c.name);
            });
        } catch (_) {}
        topicSuggestionsEl.innerHTML = Array.from(values)
            .sort((a, b) => a.localeCompare(b))
            .map((label) => `<option value="${escapeHtml(label)}"></option>`)
            .join("");
    }

    function renderSortPreview() {
        if (!sortPreviewEl) return;
        if (items.length === 0) {
            sortPreviewEl.classList.add("hidden");
            sortPreviewEl.innerHTML = "";
            return;
        }
        const preview = items.slice(0, 8).map((v, idx) => {
            const ord = v.sortOrderSet && Number(v.order) > 0 ? Number(v.order) : (idx + 1);
            return `<span class="inline-flex items-center gap-1 font-semibold"><span class="text-[#0B6E8A] tabular-nums">${ord}.</span><span>${escapeHtml(v.title)}</span></span>`;
        }).join(`<span class="text-slate-400 mx-1">→</span>`);
        const extra = items.length > 8 ? ` <span class="text-slate-500 font-medium">+${items.length - 8} more</span>` : "";
        sortPreviewEl.innerHTML = `<span class="font-bold text-slate-500 uppercase tracking-wider text-[10px] mr-2">Public order:</span>${preview}${extra}`;
        sortPreviewEl.classList.remove("hidden");
    }

    function updatePreview(meta) {
        if (!meta || (!meta.videoId && !meta.playlistId)) {
            previewCard.classList.add("hidden");
            return;
        }
        const safeThumb = isSafeYouTubeThumbUrl(meta.thumbnailUrl)
            ? meta.thumbnailUrl
            : (meta.videoId ? `https://i.ytimg.com/vi/${meta.videoId}/hqdefault.jpg` : "");
        if (safeThumb) {
            previewThumb.src = safeThumb;
            previewThumb.classList.remove("hidden");
        } else {
            previewThumb.classList.add("hidden");
        }
        previewKind.textContent = meta.kind === "playlist" ? "YouTube Playlist" : "YouTube Video";
        previewTitle.textContent = meta.title || titleInput.value.trim() || "Untitled Video";
        previewChannel.textContent = meta.channel || channelInput.value.trim() || "";
        previewCard.classList.remove("hidden");
    }

    function resetForm() {
        editingId = "";
        fetchedMeta = null;
        formEl.reset();
        statusSelect.value = "published";
        orderInput.value = String(items.length + 1);
        editBanner.classList.add("hidden");
        formHeading.textContent = "Add Video";
        saveBtn.textContent = "Save Video";
        previewCard.classList.add("hidden");
    }

    function hasDuplicate(videoId, playlistId, excludeId = "") {
        return items.find((v) => {
            if (excludeId && v.id === excludeId) return false;
            if (videoId && v.videoId && v.videoId === videoId) return true;
            if (!videoId && playlistId && v.playlistId && v.playlistId === playlistId) return true;
            return false;
        }) || null;
    }

    async function loadAll() {
        listEl.innerHTML = `<p class="text-xs text-slate-500 py-6 text-center">Loading videos...</p>`;
        try {
            items = sortVideoItems(await fetchVideos({ forceRefresh: true, includeDrafts: true }));
            updateBadge();
            void refreshTopicSuggestions();
            if (!editingId) orderInput.value = String(items.length + 1);
            renderList();
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to load videos."), "error");
            listEl.innerHTML = `<p class="text-xs text-rose-600 py-6 text-center">Could not load videos.</p>`;
        }
    }

    function renderList() {
        renderSortPreview();
        const q = searchTerm.trim().toLowerCase();
        const filtered = items.filter((v) => {
            if (filterStatus !== "all" && v.status !== filterStatus) return false;
            if (!q) return true;
            return `${v.title} ${v.channel} ${v.videoId}`.toLowerCase().includes(q);
        });

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="p-8 text-center rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500">No videos match this filter yet.</div>`;
            return;
        }

        listEl.innerHTML = filtered.map((v) => {
            const globalIdx = items.findIndex((it) => it.id === v.id);
            const canUp = globalIdx > 0;
            const canDown = globalIdx >= 0 && globalIdx < items.length - 1;
            const orderVal = Number.isFinite(Number(v.order)) && Number(v.order) > 0 ? Number(v.order) : (globalIdx + 1);
            const thumb = v.thumbnailUrl || (v.videoId ? `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg` : "");
            const isPub = v.status === "published";
            return `
            <div class="flex flex-col sm:flex-row gap-3 p-3 rounded-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/10 items-stretch sm:items-center">
                <div class="w-full sm:w-36 aspect-video rounded-xl overflow-hidden bg-slate-900 shrink-0 relative">
                    ${thumb
                        ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(v.title)}" class="w-full h-full object-cover" loading="lazy" referrerpolicy="no-referrer">`
                        : `<div class="w-full h-full flex items-center justify-center text-white text-[10px] font-bold">PLAYLIST</div>`}
                    ${v.duration ? `<span class="absolute right-1.5 bottom-1.5 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-bold tabular-nums">${escapeHtml(v.duration)}</span>` : ""}
                </div>
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[10px] font-bold tabular-nums">Order #${orderVal}</span>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isPub ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">${isPub ? "Published" : "Draft"}</span>
                    </div>
                    <h4 class="text-sm font-bold text-[#0F172A] dark:text-white line-clamp-2">${escapeHtml(v.title)}</h4>
                    ${v.channel ? `<p class="text-xs text-slate-500 truncate">${escapeHtml(v.channel)}</p>` : ""}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                    <label class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
                        <span class="sr-only">Order number</span>
                        <input type="number" min="0" step="1" data-v-order-input="${escapeHtml(v.id)}" value="${orderVal}" class="w-16 min-h-[40px] px-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold tabular-nums text-center">
                        <button type="button" data-v-order-save="${escapeHtml(v.id)}" class="min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-[#0B6E8A] cursor-pointer">Set</button>
                    </label>
                    <button type="button" data-v-move="up" data-v-id="${escapeHtml(v.id)}" ${canUp ? "" : "disabled"} aria-label="Move up" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 disabled:opacity-40 cursor-pointer inline-flex items-center justify-center font-bold">↑</button>
                    <button type="button" data-v-move="down" data-v-id="${escapeHtml(v.id)}" ${canDown ? "" : "disabled"} aria-label="Move down" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 disabled:opacity-40 cursor-pointer inline-flex items-center justify-center font-bold">↓</button>
                    <button type="button" data-v-toggle="${escapeHtml(v.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold cursor-pointer ${isPub ? "text-amber-700 hover:bg-amber-50" : "text-emerald-700 hover:bg-emerald-50"}">${isPub ? "Unpublish" : "Publish"}</button>
                    <button type="button" data-v-edit="${escapeHtml(v.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-[#0B6E8A] hover:bg-sky-50 cursor-pointer">Edit</button>
                    <button type="button" data-v-delete="${escapeHtml(v.id)}" class="min-h-[44px] px-3 rounded-xl border border-rose-200 text-xs font-bold text-rose-700 hover:bg-rose-50 cursor-pointer">Delete</button>
                </div>
            </div>`;
        }).join("");

        listEl.querySelectorAll("[data-v-order-save]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const v = items.find((it) => it.id === btn.dataset.vOrderSave);
                const input = listEl.querySelector(`[data-v-order-input="${CSS.escape(btn.dataset.vOrderSave)}"]`);
                if (!v || !input) return;
                const nextOrder = Math.max(0, Math.round(Number(input.value) || 0));
                try {
                    await updateDoc(doc(db, VIDEO_ITEMS_COLLECTION, v.id), {
                        order: nextOrder,
                        updatedAt: serverTimestamp()
                    });
                    v.order = nextOrder;
                    v.sortOrderSet = true;
                    items = sortVideoItems(items);
                    clearVideosCache();
                    renderList();
                    showStatus(`Order for "${v.title}" set to #${nextOrder}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update video order."), "error");
                }
            });
        });

        listEl.querySelectorAll("[data-v-move]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const id = btn.dataset.vId;
                const dir = btn.dataset.vMove === "up" ? -1 : 1;
                const idx = items.findIndex((it) => it.id === id);
                const targetIdx = idx + dir;
                if (idx < 0 || targetIdx < 0 || targetIdx >= items.length) return;
                const reordered = [...items];
                const [moved] = reordered.splice(idx, 1);
                reordered.splice(targetIdx, 0, moved);
                try {
                    const batch = writeBatch(db);
                    reordered.forEach((it, i) => {
                        batch.update(doc(db, VIDEO_ITEMS_COLLECTION, it.id), {
                            order: i + 1,
                            updatedAt: serverTimestamp()
                        });
                        it.order = i + 1;
                    });
                    await batch.commit();
                    items = reordered;
                    clearVideosCache();
                    renderList();
                    showStatus("Order updated.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to reorder videos."), "error");
                }
            });
        });

        listEl.querySelectorAll("[data-v-toggle]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const v = items.find((it) => it.id === btn.dataset.vToggle);
                if (!v) return;
                const nextStatus = v.status === "published" ? "draft" : "published";
                try {
                    await updateDoc(doc(db, VIDEO_ITEMS_COLLECTION, v.id), {
                        status: nextStatus,
                        updatedAt: serverTimestamp()
                    });
                    clearVideosCache();
                    v.status = nextStatus;
                    renderList();
                    showStatus(`Video marked as ${nextStatus}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update status."), "error");
                }
            });
        });

        listEl.querySelectorAll("[data-v-edit]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const v = items.find((it) => it.id === btn.dataset.vEdit);
                if (!v) return;
                editingId = v.id;
                urlInput.value = v.url;
                titleInput.value = v.title;
                channelInput.value = v.channel || "";
                durationInput.value = v.duration || "";
                orderInput.value = String(v.order || 1);
                statusSelect.value = v.status === "draft" ? "draft" : "published";
                fetchedMeta = {
                    videoId: v.videoId,
                    playlistId: v.playlistId,
                    url: v.url,
                    title: v.title,
                    channel: v.channel,
                    thumbnailUrl: v.thumbnailUrl,
                    kind: v.videoId ? "video" : "playlist"
                };
                updatePreview(fetchedMeta);
                editLabel.textContent = v.title;
                editBanner.classList.remove("hidden");
                formHeading.textContent = "Edit Video";
                saveBtn.textContent = "Update Video";
                formEl.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        });

        listEl.querySelectorAll("[data-v-delete]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const v = items.find((it) => it.id === btn.dataset.vDelete);
                if (!v) return;
                if (!confirm(`Delete video "${v.title}" permanently?`)) return;
                try {
                    await deleteDoc(doc(db, VIDEO_ITEMS_COLLECTION, v.id));
                    clearVideosCache();
                    items = items.filter((it) => it.id !== v.id);
                    if (editingId === v.id) resetForm();
                    updateBadge();
                    renderList();
                    showStatus("Video deleted.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to delete video."), "error");
                }
            });
        });
    }

    fetchBtn.addEventListener("click", async () => {
        const raw = urlInput.value.trim();
        const parsed = parseYouTubeUrl(raw);
        if (!parsed.valid) {
            showStatus(parsed.error || "Enter a valid HTTPS YouTube URL.", "error");
            return;
        }
        fetchBtn.disabled = true;
        fetchBtn.textContent = "Fetching...";
        try {
            const meta = await fetchYouTubeMetaAdmin(parsed.canonicalUrl);
            fetchedMeta = meta;
            if (!titleInput.value.trim() && meta.title) titleInput.value = meta.title;
            if (!channelInput.value.trim() && meta.channel) channelInput.value = meta.channel;
            updatePreview(meta);
            showStatus(meta.oembedOk ? "Details fetched from YouTube." : "YouTube link verified. Enter title manually.", meta.oembedOk ? "success" : "info");
        } catch (err) {
            showStatus(err?.message || "Could not fetch YouTube details.", "error");
            updatePreview({
                kind: parsed.kind,
                videoId: parsed.videoId,
                playlistId: parsed.playlistId,
                thumbnailUrl: parsed.thumbnailUrl,
                title: titleInput.value.trim(),
                channel: channelInput.value.trim()
            });
        } finally {
            fetchBtn.disabled = false;
            fetchBtn.textContent = "Fetch Details";
        }
    });

    root.querySelector("#video-cancel-edit").addEventListener("click", resetForm);
    root.querySelector("#video-reset-btn").addEventListener("click", resetForm);

    formEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const rawUrl = urlInput.value.trim();
        const parsed = parseYouTubeUrl(rawUrl);
        if (!parsed.valid) {
            showStatus(parsed.error || "Please provide a valid HTTPS YouTube URL.", "error");
            return;
        }
        const title = stripHtmlAndControl(titleInput.value, MAX_MEDIA_TITLE_LEN, "");
        if (!title) {
            showStatus("Title is required.", "error");
            return;
        }
        const dup = hasDuplicate(parsed.videoId, parsed.playlistId, editingId);
        if (dup) {
            showStatus(`Duplicate video: "${dup.title}" is already saved.`, "error");
            return;
        }

        const channel = stripHtmlAndControl(channelInput.value, MAX_MEDIA_CHANNEL_LEN, "");
        const duration = stripHtmlAndControl(durationInput.value, MAX_MEDIA_DURATION_LEN, "");
        const orderVal = Number(orderInput.value);
        const order = Number.isFinite(orderVal) && orderVal >= 0 ? Math.round(orderVal) : items.length + 1;
        const status = statusSelect.value === "draft" ? "draft" : "published";
        const thumbCandidate = fetchedMeta?.thumbnailUrl || parsed.thumbnailUrl || "";
        const thumbnailUrl = isSafeYouTubeThumbUrl(thumbCandidate)
            ? thumbCandidate
            : (parsed.videoId ? `https://i.ytimg.com/vi/${parsed.videoId}/hqdefault.jpg` : "");

        const payload = {
            videoId: parsed.videoId || "",
            playlistId: parsed.playlistId || "",
            url: parsed.canonicalUrl,
            title,
            channel,
            duration,
            thumbnailUrl,
            status,
            order,
            updatedAt: serverTimestamp()
        };

        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        try {
            if (editingId) {
                await updateDoc(doc(db, VIDEO_ITEMS_COLLECTION, editingId), payload);
                showStatus("Video updated successfully.", "success");
            } else {
                payload.createdAt = serverTimestamp();
                await addDoc(collection(db, VIDEO_ITEMS_COLLECTION), payload);
                showStatus("Video added successfully.", "success");
            }
            clearVideosCache();
            resetForm();
            await loadAll();
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to save video."), "error");
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = editingId ? "Update Video" : "Save Video";
        }
    });

    // Bulk add
    const bulkBtn = root.querySelector("#video-bulk-submit-btn");
    const bulkArea = root.querySelector("#video-bulk-textarea");
    const bulkStatus = root.querySelector("#video-bulk-status");
    const bulkReport = root.querySelector("#video-bulk-report");

    bulkBtn.addEventListener("click", async () => {
        const entries = parseBulkMediaLines(bulkArea.value);
        if (entries.length === 0) {
            showStatus("Paste at least one YouTube link.", "error");
            return;
        }
        bulkBtn.disabled = true;
        bulkBtn.textContent = "Importing...";
        const targetStatus = bulkStatus.value === "draft" ? "draft" : "published";
        const reportLines = [];
        let nextOrder = items.length + 1;
        let successCount = 0;

        for (const entry of entries) {
            const parsed = parseYouTubeUrl(entry.url);
            if (!parsed.valid) {
                reportLines.push({ ok: false, text: `Line ${entry.lineNumber}: ${parsed.error}` });
                continue;
            }
            const dup = hasDuplicate(parsed.videoId, parsed.playlistId);
            if (dup) {
                reportLines.push({ ok: false, text: `Line ${entry.lineNumber}: Skipped duplicate ("${dup.title}")` });
                continue;
            }
            let metaTitle = entry.title;
            let metaChannel = "";
            let thumb = parsed.thumbnailUrl || "";
            if (!metaTitle) {
                try {
                    const meta = await fetchYouTubeMetaAdmin(parsed.canonicalUrl);
                    metaTitle = meta.title || "";
                    metaChannel = meta.channel || "";
                    if (isSafeYouTubeThumbUrl(meta.thumbnailUrl)) thumb = meta.thumbnailUrl;
                } catch (_) {}
            }
            const safeTitle = stripHtmlAndControl(metaTitle || `YouTube Video (${parsed.videoId || parsed.playlistId})`, MAX_MEDIA_TITLE_LEN, "Untitled Video");
            try {
                const newDoc = {
                    videoId: parsed.videoId || "",
                    playlistId: parsed.playlistId || "",
                    url: parsed.canonicalUrl,
                    title: safeTitle,
                    channel: stripHtmlAndControl(metaChannel, MAX_MEDIA_CHANNEL_LEN, ""),
                    duration: "",
                    thumbnailUrl: thumb,
                    status: targetStatus,
                    order: nextOrder,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                };
                const ref = await addDoc(collection(db, VIDEO_ITEMS_COLLECTION), newDoc);
                items.push({ id: ref.id, ...newDoc });
                nextOrder += 1;
                successCount += 1;
                reportLines.push({ ok: true, text: `Line ${entry.lineNumber}: Added "${safeTitle}"` });
            } catch (err) {
                reportLines.push({ ok: false, text: `Line ${entry.lineNumber}: ${getAdminWriteErrorMessage(err, "Save failed")}` });
            }
        }

        clearVideosCache();
        bulkReport.classList.remove("hidden");
        bulkReport.innerHTML = reportLines.map(r => `<div class="${r.ok ? "text-emerald-700" : "text-rose-700"} font-medium">${escapeHtml(r.text)}</div>`).join("");
        if (successCount > 0) bulkArea.value = "";
        showStatus(`Imported ${successCount} of ${entries.length} links.`, successCount > 0 ? "success" : "error");
        bulkBtn.disabled = false;
        bulkBtn.textContent = "Import Links";
        await loadAll();
    });

    searchInput.addEventListener("input", () => {
        searchTerm = searchInput.value;
        renderList();
    });
    filterSelect.addEventListener("change", () => {
        filterStatus = filterSelect.value;
        renderList();
    });

    await loadAll();
}
