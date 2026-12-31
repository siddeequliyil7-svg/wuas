/**
 * WUAS — Admin Panel Manager for Home Updates & Footer Social Links
 * Stored inside existing Firestore `settings` collection:
 * - `settings/home_updates`
 * - `settings/social_links`
 */

import { collection, db, doc, getDocs, serverTimestamp } from "./firebase-config.js";
import { assertApprovedAdmin } from "./js/admin-actions.js";
import { getAdminWriteErrorMessage, setDoc } from "./js/admin-write-guard.js";
import { resizeImageToJpegBlob, uploadImageViaServerApi } from "./js/admin-storage-images.js";
import { fetchDarsData } from "./js/dars-store.js";
import { fetchVideos } from "./js/videos-store.js";
import {
    HOME_UPDATES_DOC_ID,
    SOCIAL_LINKS_DOC_ID,
    SOCIAL_PLATFORMS,
    UPDATE_TYPE_LABELS,
    clearHomeSettingsCache,
    fetchHomeUpdatesSetting,
    fetchSocialLinksSetting,
    formatUpdateDate,
    normalizeSocialUrl,
    normalizeWhatsAppLink,
    parseUpdateTimestampMs,
    sanitizeUpdateLink
} from "./js/home-settings-store.js";
import { sanitizeHttpsUrl, stripHtmlAndControl } from "./js/media-utils.js";

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[ch]);
}

function isBookDoc(a) {
    if (!a) return false;
    const t = String(a.type || "").toLowerCase();
    return t === "book" || t === "free" || t === "premium" || a.isBook === true;
}

function isChapterDoc(a) {
    if (!a) return false;
    return a.isChapter === true || String(a.type || "").toUpperCase() === "CHAPTER" || Boolean(a.bookId);
}

export async function initHomeSettingsAdmin(root) {
    if (!root || root.dataset.homeSettingsInitialized === "true") return;
    root.dataset.homeSettingsInitialized = "true";

    let updates = [];
    let socialLinks = {};
    let editingUpdateId = "";
    let sourceMode = "existing"; // "existing" | "custom"
    let catalog = {
        article: [],
        book: [],
        video: [],
        dars_category: [],
        dars_class: []
    };

    root.innerHTML = `
        <div class="space-y-10">
            <!-- Header -->
            <header class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                <div>
                    <h2 class="text-xl font-black text-[#0F172A] dark:text-white">Home Updates &amp; Footer Social Links</h2>
                    <p class="text-xs text-slate-500 dark:text-slate-400">Manage the Updates list below the 4 Home icons and the social icons in the footer.</p>
                </div>
                <a href="index.html" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-200 dark:border-white/15 text-xs font-bold text-[#0B6E8A] dark:text-sky-300 inline-flex items-center gap-1.5 hover:border-[#0B6E8A] shrink-0">
                    Open Home
                </a>
            </header>

            <!-- ═══ SECTION 1: HOME UPDATES ═══ -->
            <section class="space-y-5">
                <div class="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                        <h3 class="text-base font-black text-[#0F172A] dark:text-white">Home Updates Section</h3>
                        <p class="text-xs text-slate-500 dark:text-slate-400">If no visible updates are saved here, Home automatically shows the 5 newest published items across Articles, Books, Videos, and Darses.</p>
                    </div>
                    <span id="hs-updates-count" class="px-3 py-1 rounded-full bg-slate-100 dark:bg-white/10 text-slate-700 dark:text-slate-200 text-xs font-bold tabular-nums">0 Updates</span>
                </div>

                <div id="hs-updates-status" class="hidden rounded-2xl px-4 py-3 text-xs font-bold" role="status" aria-live="polite"></div>

                <form id="hs-update-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <div id="hs-edit-banner" class="hidden p-3 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                        <span>Editing update: <strong id="hs-edit-title-label"></strong></span>
                        <button type="button" id="hs-cancel-edit" class="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-rose-700 hover:bg-rose-50 cursor-pointer">Cancel Edit</button>
                    </div>

                    <!-- Mode switcher -->
                    <div class="inline-flex rounded-xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/15 p-1 gap-1">
                        <button type="button" id="hs-mode-existing" class="min-h-[38px] px-4 rounded-lg text-xs font-bold bg-[#0B6E8A] text-white cursor-pointer">Pick Existing Item</button>
                        <button type="button" id="hs-mode-custom" class="min-h-[38px] px-4 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">Custom Update</button>
                    </div>

                    <!-- Existing item picker -->
                    <div id="hs-existing-fields" class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Content Type</span>
                            <select id="hs-source-type" class="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-bold text-[#0F172A] dark:text-white">
                                <option value="article">Article</option>
                                <option value="book">Book</option>
                                <option value="video">Video</option>
                                <option value="dars_category">Dars Series (Folder)</option>
                                <option value="dars_class">Dars Class</option>
                            </select>
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Select Item</span>
                            <select id="hs-source-item" class="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white">
                                <option value="">Loading items...</option>
                            </select>
                        </label>
                    </div>

                    <!-- Custom & shared fields -->
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>Title *</span>
                            <input type="text" id="hs-title-input" placeholder="Short headline shown in Updates" maxlength="160" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white">
                        </label>

                        <label id="hs-text-wrap" class="hidden block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>Short Text (optional)</span>
                            <textarea id="hs-text-input" rows="2" maxlength="320" placeholder="One or two short lines..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white"></textarea>
                        </label>

                        <label id="hs-link-wrap" class="hidden block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>Link (optional — https:// or site path like /contact.html)</span>
                            <input type="text" id="hs-link-input" placeholder="https://... or /article.html?id=..." class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white">
                        </label>

                        <div id="hs-image-wrap" class="hidden sm:col-span-2 space-y-2">
                            <div class="flex items-end gap-2.5 flex-wrap">
                                <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 flex-1 min-w-[200px]">
                                    <span>Image URL (optional, https://)</span>
                                    <input type="url" id="hs-image-input" placeholder="https://..." class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white">
                                </label>
                                <label class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-300 dark:border-white/20 text-xs font-bold text-[#0B6E8A] dark:text-sky-300 inline-flex items-center cursor-pointer hover:border-[#0B6E8A]">
                                    <span id="hs-upload-label">Upload Image</span>
                                    <input type="file" id="hs-image-file" accept="image/*" class="sr-only">
                                </label>
                            </div>
                        </div>

                        <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input type="checkbox" id="hs-visible-input" checked class="w-4 h-4 accent-[#0B6E8A]">
                            <span>Visible on Home page</span>
                        </label>
                    </div>

                    <div class="flex items-center gap-3 pt-1">
                        <button type="submit" id="hs-save-update-btn" class="min-h-[44px] px-5 rounded-xl bg-[#0B6E8A] hover:bg-[#08556B] text-white text-xs font-bold cursor-pointer">
                            Add Update
                        </button>
                    </div>
                </form>

                <!-- Saved updates list -->
                <div class="bg-white dark:bg-[#12141d] rounded-2xl border border-slate-200 dark:border-white/10 overflow-hidden">
                    <div class="px-4 py-3 bg-slate-50 dark:bg-white/5 border-b border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300">
                        Saved Updates Order
                    </div>
                    <div id="hs-updates-list" class="divide-y divide-slate-200/70 dark:divide-white/10"></div>
                </div>
            </section>

            <!-- ═══ SECTION 2: FOOTER SOCIAL LINKS ═══ -->
            <section class="space-y-5 pt-6 border-t border-slate-200 dark:border-white/10">
                <div>
                    <h3 class="text-base font-black text-[#0F172A] dark:text-white">Footer Social Links</h3>
                    <p class="text-xs text-slate-500 dark:text-slate-400">An icon appears in the footer only when its link is set and turned on. For WhatsApp, paste a channel/group link or a phone number (e.g. +91 98765 43210).</p>
                </div>

                <div id="hs-social-status" class="hidden rounded-2xl px-4 py-3 text-xs font-bold" role="status" aria-live="polite"></div>

                <form id="hs-social-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <div id="hs-social-rows" class="space-y-4">
                        ${SOCIAL_PLATFORMS.map(p => `
                            <div class="bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/10 rounded-2xl p-4 space-y-2">
                                <div class="flex items-center justify-between gap-3">
                                    <label for="hs-social-url-${p.key}" class="text-xs font-black text-[#0F172A] dark:text-white">${escapeHtml(p.label)}</label>
                                    <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                                        <input type="checkbox" id="hs-social-enabled-${p.key}" class="w-4 h-4 accent-[#0B6E8A]">
                                        <span>Show</span>
                                    </label>
                                </div>
                                <input type="text" id="hs-social-url-${p.key}" placeholder="${escapeHtml(p.placeholder)}" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-white/15 bg-white dark:bg-[#12141d] text-xs font-medium text-[#0F172A] dark:text-white">
                                ${p.key === "whatsapp" ? `<p id="hs-whatsapp-preview" class="text-[11px] text-[#0B6E8A] dark:text-sky-300 min-h-[1rem]"></p>` : ""}
                            </div>
                        `).join("")}
                    </div>
                    <div class="pt-1">
                        <button type="submit" id="hs-save-social-btn" class="min-h-[44px] px-5 rounded-xl bg-[#0B6E8A] hover:bg-[#08556B] text-white text-xs font-bold cursor-pointer">
                            Save Social Links
                        </button>
                    </div>
                </form>
            </section>
        </div>
    `;

    const updatesStatusEl = root.querySelector("#hs-updates-status");
    const socialStatusEl = root.querySelector("#hs-social-status");
    const updatesCountEl = root.querySelector("#hs-updates-count");
    const updatesListEl = root.querySelector("#hs-updates-list");
    const formEl = root.querySelector("#hs-update-form");
    const editBannerEl = root.querySelector("#hs-edit-banner");
    const editTitleLabelEl = root.querySelector("#hs-edit-title-label");
    const cancelEditBtn = root.querySelector("#hs-cancel-edit");
    const modeExistingBtn = root.querySelector("#hs-mode-existing");
    const modeCustomBtn = root.querySelector("#hs-mode-custom");
    const existingFieldsEl = root.querySelector("#hs-existing-fields");
    const sourceTypeEl = root.querySelector("#hs-source-type");
    const sourceItemEl = root.querySelector("#hs-source-item");
    const titleInputEl = root.querySelector("#hs-title-input");
    const textWrapEl = root.querySelector("#hs-text-wrap");
    const textInputEl = root.querySelector("#hs-text-input");
    const linkWrapEl = root.querySelector("#hs-link-wrap");
    const linkInputEl = root.querySelector("#hs-link-input");
    const imageWrapEl = root.querySelector("#hs-image-wrap");
    const imageInputEl = root.querySelector("#hs-image-input");
    const imageFileEl = root.querySelector("#hs-image-file");
    const uploadLabelEl = root.querySelector("#hs-upload-label");
    const visibleInputEl = root.querySelector("#hs-visible-input");
    const saveUpdateBtn = root.querySelector("#hs-save-update-btn");
    const socialFormEl = root.querySelector("#hs-social-form");
    const waInputEl = root.querySelector("#hs-social-url-whatsapp");
    const waPreviewEl = root.querySelector("#hs-whatsapp-preview");

    function showStatus(el, msg, isError = false) {
        if (!el) return;
        el.textContent = msg;
        el.className = `rounded-2xl px-4 py-3 text-xs font-bold ${isError ? "bg-rose-50 text-rose-800 border border-rose-200" : "bg-emerald-50 text-emerald-800 border border-emerald-200"}`;
        el.classList.remove("hidden");
    }

    function setSourceMode(nextMode) {
        sourceMode = nextMode === "custom" ? "custom" : "existing";
        const isCustom = sourceMode === "custom";
        existingFieldsEl.classList.toggle("hidden", isCustom);
        textWrapEl.classList.toggle("hidden", !isCustom);
        linkWrapEl.classList.toggle("hidden", !isCustom);
        imageWrapEl.classList.toggle("hidden", !isCustom);

        modeExistingBtn.className = isCustom
            ? "min-h-[38px] px-4 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
            : "min-h-[38px] px-4 rounded-lg text-xs font-bold bg-[#0B6E8A] text-white cursor-pointer";
        modeCustomBtn.className = isCustom
            ? "min-h-[38px] px-4 rounded-lg text-xs font-bold bg-[#0B6E8A] text-white cursor-pointer"
            : "min-h-[38px] px-4 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer";
    }

    function populateSourceItemSelect() {
        const type = sourceTypeEl.value;
        const list = catalog[type] || [];
        if (list.length === 0) {
            sourceItemEl.innerHTML = `<option value="">No items found for this type</option>`;
            return;
        }
        sourceItemEl.innerHTML = `<option value="">Choose an item...</option>` + list.map(it =>
            `<option value="${escapeHtml(it.id)}">${escapeHtml(it.title)}</option>`
        ).join("");
    }

    function resetUpdateForm() {
        editingUpdateId = "";
        editBannerEl.classList.add("hidden");
        saveUpdateBtn.textContent = "Add Update";
        titleInputEl.value = "";
        textInputEl.value = "";
        linkInputEl.value = "";
        imageInputEl.value = "";
        visibleInputEl.checked = true;
        sourceItemEl.value = "";
        setSourceMode("existing");
    }

    function updateWhatsAppPreview() {
        if (!waPreviewEl || !waInputEl) return;
        const raw = waInputEl.value.trim();
        if (!raw) {
            waPreviewEl.textContent = "";
            return;
        }
        const normalized = normalizeWhatsAppLink(raw);
        waPreviewEl.textContent = normalized
            ? `Will open: ${normalized}`
            : "Enter a valid https:// WhatsApp link or 7–15 digit phone number.";
    }

    async function persistUpdates(nextUpdates, message) {
        await assertApprovedAdmin();
        const ordered = nextUpdates.map((it, idx) => ({ ...it, order: idx + 1 }));
        await setDoc(doc(db, "settings", HOME_UPDATES_DOC_ID), {
            items: ordered,
            updatedAt: serverTimestamp()
        });
        updates = ordered;
        clearHomeSettingsCache();
        renderUpdatesList();
        showStatus(updatesStatusEl, message || "Updates saved.");
    }

    function renderUpdatesList() {
        const visibleCount = updates.filter(u => u.visible !== false).length;
        updatesCountEl.textContent = `${visibleCount} Visible / ${updates.length} Total`;

        if (updates.length === 0) {
            updatesListEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500 dark:text-slate-400">No custom updates added yet. Home will automatically show the 5 newest published items.</div>`;
            return;
        }

        updatesListEl.innerHTML = updates.map((it, idx) => {
            const typeLabel = UPDATE_TYPE_LABELS[it.sourceType] || "Update";
            const dateLabel = formatUpdateDate(it.dateMs) || "No date";
            const thumb = it.imageUrl
                ? `<img src="${escapeHtml(it.imageUrl)}" alt="" class="w-14 h-11 rounded-lg object-cover shrink-0 bg-slate-100">`
                : `<div class="w-14 h-11 rounded-lg bg-slate-100 dark:bg-white/10 text-[10px] font-bold text-slate-500 flex items-center justify-center shrink-0">${escapeHtml(typeLabel)}</div>`;
            return `
                <div class="p-3.5 flex items-center gap-3 flex-wrap sm:flex-nowrap${it.visible === false ? " opacity-60" : ""}">
                    ${thumb}
                    <div class="flex-1 min-w-[160px]">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-[10px] font-bold uppercase tracking-wider text-[#0B6E8A] dark:text-sky-300">${escapeHtml(typeLabel)}</span>
                            <span class="text-[11px] text-slate-500 tabular-nums">${escapeHtml(dateLabel)}</span>
                            ${it.visible === false ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-200 dark:bg-white/10 text-slate-700 dark:text-slate-300">Hidden</span>` : ""}
                        </div>
                        <div class="text-xs font-bold text-[#0F172A] dark:text-white truncate">${escapeHtml(it.title)}</div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        <button type="button" data-hs-act="up" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} class="min-w-[40px] min-h-[40px] rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-xs font-bold disabled:opacity-35 cursor-pointer" aria-label="Move up">↑</button>
                        <button type="button" data-hs-act="down" data-idx="${idx}" ${idx === updates.length - 1 ? "disabled" : ""} class="min-w-[40px] min-h-[40px] rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-xs font-bold disabled:opacity-35 cursor-pointer" aria-label="Move down">↓</button>
                        <button type="button" data-hs-act="toggle" data-idx="${idx}" class="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-xs font-bold cursor-pointer">${it.visible === false ? "Show" : "Hide"}</button>
                        <button type="button" data-hs-act="edit" data-idx="${idx}" class="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-white/15 bg-white dark:bg-white/5 text-xs font-bold text-[#0B6E8A] dark:text-sky-300 cursor-pointer">Edit</button>
                        <button type="button" data-hs-act="delete" data-idx="${idx}" class="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-rose-50 text-xs font-bold text-rose-700 cursor-pointer">Delete</button>
                    </div>
                </div>
            `;
        }).join("");

        updatesListEl.querySelectorAll("[data-hs-act]").forEach(btn => {
            btn.addEventListener("click", async () => {
                const act = btn.dataset.hsAct;
                const idx = Number(btn.dataset.idx);
                const item = updates[idx];
                if (!item) return;

                try {
                    if (act === "up" && idx > 0) {
                        const next = [...updates];
                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                        await persistUpdates(next, "Order updated.");
                    } else if (act === "down" && idx < updates.length - 1) {
                        const next = [...updates];
                        [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                        await persistUpdates(next, "Order updated.");
                    } else if (act === "toggle") {
                        const next = updates.map((u, i) => i === idx ? { ...u, visible: u.visible === false } : u);
                        await persistUpdates(next, item.visible === false ? "Update is now visible." : "Update hidden.");
                    } else if (act === "edit") {
                        editingUpdateId = item.id;
                        editTitleLabelEl.textContent = item.title;
                        editBannerEl.classList.remove("hidden");
                        saveUpdateBtn.textContent = "Save Changes";
                        setSourceMode(item.kind === "existing" ? "existing" : "custom");
                        if (item.kind === "existing") {
                            sourceTypeEl.value = catalog[item.sourceType] ? item.sourceType : "article";
                            populateSourceItemSelect();
                            sourceItemEl.value = item.sourceId || "";
                        }
                        titleInputEl.value = item.title || "";
                        textInputEl.value = item.text || "";
                        linkInputEl.value = item.link || "";
                        imageInputEl.value = item.imageUrl || "";
                        visibleInputEl.checked = item.visible !== false;
                        formEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    } else if (act === "delete") {
                        if (!window.confirm(`Delete update "${item.title}"?`)) return;
                        const next = updates.filter((_, i) => i !== idx);
                        await persistUpdates(next, "Update deleted.");
                        if (editingUpdateId === item.id) resetUpdateForm();
                    }
                } catch (err) {
                    showStatus(updatesStatusEl, getAdminWriteErrorMessage(err, "update"), true);
                }
            });
        });
    }

    // Event bindings
    modeExistingBtn.addEventListener("click", () => setSourceMode("existing"));
    modeCustomBtn.addEventListener("click", () => setSourceMode("custom"));
    cancelEditBtn.addEventListener("click", resetUpdateForm);
    sourceTypeEl.addEventListener("change", populateSourceItemSelect);
    sourceItemEl.addEventListener("change", () => {
        const list = catalog[sourceTypeEl.value] || [];
        const picked = list.find(it => it.id === sourceItemEl.value);
        if (picked && !editingUpdateId) {
            titleInputEl.value = picked.title;
        }
    });
    if (waInputEl) waInputEl.addEventListener("input", updateWhatsAppPreview);

    // Image upload via Vercel Blob (/api/upload-image)
    imageFileEl.addEventListener("change", async () => {
        const file = imageFileEl.files?.[0];
        if (!file) return;
        uploadLabelEl.textContent = "Uploading...";
        try {
            const adminUser = await assertApprovedAdmin();
            const idToken = await adminUser.getIdToken();
            const blob = await resizeImageToJpegBlob(file, 960, 0.82);
            const path = `updates/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
            const uploadedUrl = await uploadImageViaServerApi({
                file: blob,
                path,
                idToken,
                contentType: "image/jpeg"
            });
            const resolvedUrl = (typeof uploadedUrl === "string" && uploadedUrl.trim())
                ? uploadedUrl.trim()
                : String(
                    uploadedUrl?.url ||
                    uploadedUrl?.downloadUrl ||
                    uploadedUrl?.downloadURL ||
                    uploadedUrl?.blob?.url ||
                    uploadedUrl?.blob?.downloadUrl ||
                    uploadedUrl?.data?.url ||
                    uploadedUrl?.data?.downloadUrl ||
                    uploadedUrl ||
                    ""
                ).trim();
            if (!resolvedUrl || !/^https?:\/\//i.test(resolvedUrl)) {
                throw new Error("Upload did not return a valid URL.");
            }
            imageInputEl.value = resolvedUrl;
            showStatus(updatesStatusEl, "Image uploaded.");
        } catch (err) {
            const errorMsg = String(err?.message || err?.error || err || "Image upload failed.").trim();
            showStatus(updatesStatusEl, errorMsg, true);
        } finally {
            uploadLabelEl.textContent = "Upload Image";
            imageFileEl.value = "";
        }
    });

    // Save Update form
    formEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = stripHtmlAndControl(titleInputEl.value.trim(), 160, "");
        if (!title) {
            showStatus(updatesStatusEl, "Please enter a title for the update.", true);
            return;
        }

        let newRecord;
        if (sourceMode === "existing") {
            const sType = sourceTypeEl.value;
            const sId = sourceItemEl.value;
            const picked = (catalog[sType] || []).find(it => it.id === sId);
            if (!picked) {
                showStatus(updatesStatusEl, "Please choose an existing item from the list.", true);
                return;
            }
            newRecord = {
                id: editingUpdateId || `upd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                kind: "existing",
                sourceType: sType,
                sourceId: picked.id,
                sourceFolderId: picked.folderId || "",
                title,
                text: "",
                imageUrl: picked.imageUrl || "",
                link: picked.link || "",
                dateMs: picked.dateMs || Date.now(),
                visible: visibleInputEl.checked
            };
        } else {
            const rawImg = imageInputEl.value.trim();
            const imageUrl = rawImg ? sanitizeHttpsUrl(rawImg) : "";
            if (rawImg && !imageUrl) {
                showStatus(updatesStatusEl, "Image URL must start with https://", true);
                return;
            }
            const rawLink = linkInputEl.value.trim();
            const link = rawLink ? sanitizeUpdateLink(rawLink) : "";
            if (rawLink && !link) {
                showStatus(updatesStatusEl, "Link must start with https:// or a relative site path like /contact.html", true);
                return;
            }
            const existing = editingUpdateId ? updates.find(u => u.id === editingUpdateId) : null;
            newRecord = {
                id: editingUpdateId || `upd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                kind: "custom",
                sourceType: "custom",
                sourceId: "",
                sourceFolderId: "",
                title,
                text: stripHtmlAndControl(textInputEl.value.trim(), 320, ""),
                imageUrl,
                link,
                dateMs: existing?.dateMs || Date.now(),
                visible: visibleInputEl.checked
            };
        }

        const next = editingUpdateId
            ? updates.map(u => u.id === editingUpdateId ? newRecord : u)
            : [newRecord, ...updates];

        try {
            await persistUpdates(next, editingUpdateId ? "Update saved." : "Update added.");
            resetUpdateForm();
        } catch (err) {
            showStatus(updatesStatusEl, getAdminWriteErrorMessage(err, "save update"), true);
        }
    });

    // Save Social Links form
    socialFormEl.addEventListener("submit", async (e) => {
        e.preventDefault();
        const payload = {};
        for (const p of SOCIAL_PLATFORMS) {
            const input = root.querySelector(`#hs-social-url-${p.key}`);
            const toggle = root.querySelector(`#hs-social-enabled-${p.key}`);
            const raw = String(input?.value || "").trim();
            const normalized = normalizeSocialUrl(p.key, raw);
            if (raw && !normalized) {
                showStatus(
                    socialStatusEl,
                    p.key === "whatsapp"
                        ? "WhatsApp must be a valid https:// link or a phone number (7–15 digits)."
                        : `${p.label} link must be a valid https:// URL.`,
                    true
                );
                return;
            }
            payload[p.key] = {
                rawInput: raw,
                url: normalized,
                enabled: Boolean(toggle?.checked) && Boolean(normalized)
            };
        }
        try {
            await assertApprovedAdmin();
            await setDoc(doc(db, "settings", SOCIAL_LINKS_DOC_ID), {
                ...payload,
                updatedAt: serverTimestamp()
            });
            socialLinks = payload;
            clearHomeSettingsCache();
            showStatus(socialStatusEl, "Social links saved.");
        } catch (err) {
            showStatus(socialStatusEl, getAdminWriteErrorMessage(err, "save social links"), true);
        }
    });

    // Load initial data & catalog
    try {
        const [savedUpdates, savedSocial, artSnap, videos, darsData] = await Promise.all([
            fetchHomeUpdatesSetting({ forceRefresh: true }),
            fetchSocialLinksSetting({ forceRefresh: true }),
            getDocs(collection(db, "articles")).catch(() => null),
            fetchVideos({ forceRefresh: true, includeDrafts: false }).catch(() => []),
            fetchDarsData({ forceRefresh: true, includeHidden: false }).catch(() => ({ folders: [], classes: [] }))
        ]);

        updates = savedUpdates?.items || [];
        socialLinks = savedSocial || {};

        if (artSnap) {
            artSnap.forEach(snap => {
                const d = snap.data() || {};
                if (isChapterDoc(d)) return;
                const status = String(d.status || "published").toLowerCase();
                if (status === "draft" || d.deleted === true || d.isDeleted === true || d.hidden === true) return;
                const entry = {
                    id: snap.id,
                    title: stripHtmlAndControl(d.title || snap.id, 160, snap.id),
                    imageUrl: sanitizeHttpsUrl(d.homeImageUrl || d.coverThumbUrl || d.coverImageUrl || d.imageUrl || d.image || ""),
                    link: "",
                    dateMs: parseUpdateTimestampMs(d.publishedAt || d.createdAt || d.updatedAt || d.date || 0)
                };
                if (isBookDoc(d)) catalog.book.push(entry);
                else catalog.article.push(entry);
            });
        }

        catalog.video = (videos || []).map(v => ({
            id: v.id,
            title: v.title,
            imageUrl: v.thumbnailUrl || "",
            link: v.url || "",
            dateMs: parseUpdateTimestampMs(v.createdAt || v.updatedAt || 0)
        }));

        catalog.dars_category = (darsData?.folders || []).map(f => ({
            id: f.id,
            title: f.title,
            imageUrl: f.coverUrl || "",
            link: `#darses/${encodeURIComponent(f.slug || f.id)}`,
            dateMs: parseUpdateTimestampMs(f.createdAt || f.updatedAt || 0)
        }));

        catalog.dars_class = (darsData?.classes || []).map(c => ({
            id: c.id,
            folderId: c.categoryId || "",
            title: c.title,
            imageUrl: c.videoId ? `https://i.ytimg.com/vi/${c.videoId}/hqdefault.jpg` : "",
            link: c.url || "",
            dateMs: parseUpdateTimestampMs(c.createdAt || c.updatedAt || 0)
        }));

        Object.keys(catalog).forEach(k => catalog[k].sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0)));

        populateSourceItemSelect();
        renderUpdatesList();

        for (const p of SOCIAL_PLATFORMS) {
            const entry = socialLinks[p.key] || {};
            const input = root.querySelector(`#hs-social-url-${p.key}`);
            const toggle = root.querySelector(`#hs-social-enabled-${p.key}`);
            if (input) input.value = entry.rawInput || entry.url || "";
            if (toggle) toggle.checked = Boolean(entry.enabled);
        }
        updateWhatsAppPreview();
    } catch (err) {
        showStatus(updatesStatusEl, err?.message || "Failed to load Home settings.", true);
    }
}
