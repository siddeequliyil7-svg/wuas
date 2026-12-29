/**
 * WUAS — Admin Panel Manager for Darses (Folders & Classes)
 *
 * Uses existing Firestore collections permitted by firestore.rules:
 * - Folders stored in `categories` (`kind: "dars_folder"`, ID prefixed `dars-`)
 * - Classes stored in `articles` (`type: "DARS_CLASS"`, `status: "published"`, `categoryId: <folderId>`)
 *
 * Strict edit behavior:
 * - Editing an existing folder ALWAYS calls `updateDoc(doc(db, "categories", editingId), ...)`.
 * - Editing an existing class ALWAYS calls `updateDoc(doc(db, "articles", editingId), ...)`.
 * - Never duplicates an existing document on edit.
 */

import { collection, db, doc, serverTimestamp, writeBatch } from "./firebase-config.js";
import { addDoc, deleteDoc, getAdminWriteErrorMessage, setDoc, updateDoc } from "./js/admin-write-guard.js";
import {
    DARS_ACCENT_PRESETS,
    DARS_CLASS_TYPE,
    DARS_FOLDER_KIND,
    buildDarsFolderId,
    buildDarsFolderSlug,
    clearDarsCache,
    detectDarsLinkType,
    extractYouTubeVideoId,
    fetchDarsData,
    getDarsExternalPlayUrl,
    isTelegramUrl,
    sanitizeDarsUrl
} from "./js/dars-store.js";
import { sanitizeColor, sanitizeImageUrl } from "./schema-validator.js";

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[ch]);
}

export async function initDarsAdmin(root) {
    if (!root || root.dataset.darsInitialized === "true") return;
    root.dataset.darsInitialized = "true";

    let folders = [];
    let classes = [];
    let activeSubTab = "folders";
    let activeClassFolderFilter = "ALL";
    let editingFolderId = "";
    let editingClassId = "";

    root.innerHTML = `
        <div class="space-y-6">
            <header class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                <div class="flex items-center gap-3">
                    <div class="w-11 h-11 rounded-2xl bg-[#E0F2FE] text-[#0284C7] flex items-center justify-center shrink-0">
                        <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="M6 10.5V16c0 1.8 2.7 3 6 3s6-1.2 6-3v-5.5"/></svg>
                    </div>
                    <div>
                        <h2 class="text-xl font-black text-[#0F172A] dark:text-white">Darses Manager</h2>
                        <p class="text-xs text-slate-500 dark:text-slate-400">Organize study circle folders (Khulasa, Tazkiya, Tafseer...) and YouTube / Telegram classes.</p>
                    </div>
                </div>
                <div class="flex items-center gap-2 text-xs font-bold">
                    <span id="dars-admin-folder-count" class="px-3 py-1 rounded-full bg-sky-50 text-sky-800 border border-sky-200">0 Folders</span>
                    <span id="dars-admin-class-count" class="px-3 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200">0 Classes</span>
                </div>
            </header>

            <!-- Sub-navigation Tabs -->
            <div class="inline-flex p-1 rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 gap-1">
                <button type="button" data-dars-subtab="folders" class="px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer bg-white text-[#0F172A] shadow-sm">
                    Manage Categories (Folders)
                </button>
                <button type="button" data-dars-subtab="classes" class="px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-slate-600 hover:text-[#0F172A]">
                    Manage Classes (Inside Folder)
                </button>
            </div>

            <div id="dars-admin-status" class="hidden rounded-2xl px-4 py-3 text-xs font-bold" role="status" aria-live="polite"></div>

            <!-- ═══ SUB-TAB 1: MANAGE FOLDERS ═══ -->
            <section id="dars-pane-folders" class="space-y-6">
                <form id="dars-folder-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <input type="hidden" id="dars-folder-editing-id" value="">

                    <div id="dars-folder-edit-banner" class="hidden p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                        <span>Editing folder: <strong id="dars-folder-edit-name" class="text-[#0F172A]"></strong> <span id="dars-folder-edit-docid" class="font-mono text-[10px] text-amber-700 ml-1"></span></span>
                        <button type="button" id="dars-folder-cancel-edit" class="px-3 py-1 rounded-xl bg-white border border-amber-300 text-rose-600 hover:bg-rose-50 cursor-pointer">Cancel Edit</button>
                    </div>

                    <div class="flex items-center justify-between">
                        <h3 id="dars-folder-form-heading" class="text-sm font-black text-[#0F172A] dark:text-white">Create New Category / Folder</h3>
                        <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input type="checkbox" id="dars-folder-visible" checked class="w-4 h-4 accent-[#0284C7] rounded">
                            <span>Visible to readers</span>
                        </label>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Folder Title *</span>
                            <input type="text" id="dars-folder-title" maxlength="120" required placeholder="e.g. Khulasa, Tazkiya, Tafseer" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white focus:border-[#0284C7] focus:ring-2 focus:ring-sky-200 outline-none">
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Speaker / Ustad (Optional)</span>
                            <input type="text" id="dars-folder-speaker" maxlength="120" placeholder="e.g. Ust. Ahmad Faizy" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-medium text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                    </div>

                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Short Description (Optional)</span>
                        <textarea id="dars-folder-desc" rows="2" maxlength="320" placeholder="Brief overview of this series or dars collection..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-normal text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none"></textarea>
                    </label>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>Cover Image URL (Optional HTTPS URL)</span>
                            <input type="url" id="dars-folder-cover" placeholder="https://..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Display Order</span>
                            <input type="number" id="dars-folder-order" value="10" step="1" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-bold text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                    </div>

                    <div class="space-y-2">
                        <span class="block text-xs font-bold text-slate-700 dark:text-slate-300">Folder Icon Accent Color</span>
                        <div class="flex flex-wrap items-center gap-2">
                            <input type="color" id="dars-folder-color" value="#0284C7" class="w-9 h-9 rounded-lg border border-slate-300 cursor-pointer p-0.5 bg-white">
                            ${DARS_ACCENT_PRESETS.map(p => `
                                <button type="button" data-dars-color="${p.hex}" class="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:border-[#0284C7] text-[11px] font-bold text-slate-700 flex items-center gap-1.5 cursor-pointer">
                                    <span class="w-3 h-3 rounded-full shrink-0" style="background:${p.hex}"></span>
                                    <span>${escapeHtml(p.label)}</span>
                                </button>
                            `).join("")}
                        </div>
                    </div>

                    <div class="flex items-center gap-3 pt-1">
                        <button type="submit" id="dars-folder-submit-btn" class="px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-bold shadow-sm transition cursor-pointer">
                            Save Folder
                        </button>
                        <button type="button" id="dars-folder-reset-btn" class="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold transition cursor-pointer">
                            Clear Form
                        </button>
                    </div>
                </form>

                <div class="space-y-3">
                    <div class="flex items-center justify-between">
                        <h3 class="text-sm font-black text-[#0F172A] dark:text-white">Existing Dars Folders</h3>
                        <button type="button" id="dars-refresh-btn" class="text-xs font-bold text-[#0284C7] hover:underline cursor-pointer">Refresh</button>
                    </div>
                    <div id="dars-folders-list" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <p class="text-xs text-slate-400 col-span-full py-6 text-center">Loading Dars folders...</p>
                    </div>
                </div>
            </section>

            <!-- ═══ SUB-TAB 2: MANAGE CLASSES ═══ -->
            <section id="dars-pane-classes" class="hidden space-y-6">
                <form id="dars-class-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <input type="hidden" id="dars-class-editing-id" value="">

                    <div id="dars-class-edit-banner" class="hidden p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                        <span>Editing class: <strong id="dars-class-edit-title" class="text-[#0F172A]"></strong> <span id="dars-class-edit-docid" class="font-mono text-[10px] text-amber-700 ml-1"></span></span>
                        <button type="button" id="dars-class-cancel-edit" class="px-3 py-1 rounded-xl bg-white border border-amber-300 text-rose-600 hover:bg-rose-50 cursor-pointer">Cancel Edit</button>
                    </div>

                    <div class="flex items-center justify-between flex-wrap gap-2">
                        <h3 id="dars-class-form-heading" class="text-sm font-black text-[#0F172A] dark:text-white">Add New Class to Folder</h3>
                        <label class="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                            <input type="checkbox" id="dars-class-visible" checked class="w-4 h-4 accent-[#0284C7] rounded">
                            <span>Published</span>
                        </label>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>Select Category / Folder *</span>
                            <select id="dars-class-folder" required class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                                <option value="">Select a folder...</option>
                            </select>
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Part / Order Number</span>
                            <input type="number" id="dars-class-order" min="1" step="1" value="1" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-bold text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                    </div>

                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Class Title *</span>
                        <input type="text" id="dars-class-title" maxlength="200" required placeholder="e.g. Part 1: Introduction to Tazkiya" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                    </label>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                            <span>YouTube or Telegram URL *</span>
                            <input type="url" id="dars-class-url" required placeholder="https://youtu.be/... or https://t.me/..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Link Type</span>
                            <select id="dars-class-linktype" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                                <option value="auto">Auto-detect</option>
                                <option value="youtube">YouTube</option>
                                <option value="telegram">Telegram</option>
                            </select>
                        </label>
                    </div>

                    <div id="dars-class-url-preview" class="hidden rounded-2xl border border-slate-200 bg-white dark:bg-[#0F172A] p-3 flex items-center gap-3"></div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Speaker Override (Optional)</span>
                            <input type="text" id="dars-class-speaker" maxlength="120" placeholder="Leave blank to use folder speaker" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Short Note / Duration / Date (Optional)</span>
                            <input type="text" id="dars-class-note" maxlength="140" placeholder="e.g. 42 min · Week 1" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white focus:border-[#0284C7] outline-none">
                        </label>
                    </div>

                    <div class="flex items-center gap-3 pt-1">
                        <button type="submit" id="dars-class-submit-btn" class="px-5 py-2.5 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-xs font-bold shadow-sm transition cursor-pointer">
                            Save Class
                        </button>
                        <button type="button" id="dars-class-reset-btn" class="px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-bold transition cursor-pointer">
                            Clear Form
                        </button>
                    </div>
                </form>

                <div class="space-y-3">
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <h3 class="text-sm font-black text-[#0F172A] dark:text-white">Classes List</h3>
                        <select id="dars-class-filter" class="px-3 py-2 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold text-slate-700 dark:text-white outline-none">
                            <option value="ALL">All Folders</option>
                        </select>
                    </div>
                    <div id="dars-classes-list" class="space-y-2.5">
                        <p class="text-xs text-slate-400 py-6 text-center">Loading classes...</p>
                    </div>
                </div>
            </section>
        </div>
    `;

    // DOM References
    const statusEl = root.querySelector("#dars-admin-status");
    const folderCountBadge = root.querySelector("#dars-admin-folder-count");
    const classCountBadge = root.querySelector("#dars-admin-class-count");
    const tabBadge = document.getElementById("tab-darses-badge");

    const subtabButtons = Array.from(root.querySelectorAll("[data-dars-subtab]"));
    const paneFolders = root.querySelector("#dars-pane-folders");
    const paneClasses = root.querySelector("#dars-pane-classes");

    const folderForm = root.querySelector("#dars-folder-form");
    const folderEditingInput = root.querySelector("#dars-folder-editing-id");
    const folderEditBanner = root.querySelector("#dars-folder-edit-banner");
    const folderEditName = root.querySelector("#dars-folder-edit-name");
    const folderEditDocId = root.querySelector("#dars-folder-edit-docid");
    const folderFormHeading = root.querySelector("#dars-folder-form-heading");
    const folderTitleInput = root.querySelector("#dars-folder-title");
    const folderSpeakerInput = root.querySelector("#dars-folder-speaker");
    const folderDescInput = root.querySelector("#dars-folder-desc");
    const folderCoverInput = root.querySelector("#dars-folder-cover");
    const folderOrderInput = root.querySelector("#dars-folder-order");
    const folderColorInput = root.querySelector("#dars-folder-color");
    const folderVisibleInput = root.querySelector("#dars-folder-visible");
    const folderSubmitBtn = root.querySelector("#dars-folder-submit-btn");
    const foldersListEl = root.querySelector("#dars-folders-list");

    const classForm = root.querySelector("#dars-class-form");
    const classEditingInput = root.querySelector("#dars-class-editing-id");
    const classEditBanner = root.querySelector("#dars-class-edit-banner");
    const classEditTitle = root.querySelector("#dars-class-edit-title");
    const classEditDocId = root.querySelector("#dars-class-edit-docid");
    const classFormHeading = root.querySelector("#dars-class-form-heading");
    const classFolderSelect = root.querySelector("#dars-class-folder");
    const classOrderInput = root.querySelector("#dars-class-order");
    const classTitleInput = root.querySelector("#dars-class-title");
    const classUrlInput = root.querySelector("#dars-class-url");
    const classLinkTypeSelect = root.querySelector("#dars-class-linktype");
    const classUrlPreview = root.querySelector("#dars-class-url-preview");
    const classSpeakerInput = root.querySelector("#dars-class-speaker");
    const classNoteInput = root.querySelector("#dars-class-note");
    const classVisibleInput = root.querySelector("#dars-class-visible");
    const classSubmitBtn = root.querySelector("#dars-class-submit-btn");
    const classFilterSelect = root.querySelector("#dars-class-filter");
    const classesListEl = root.querySelector("#dars-classes-list");

    let statusTimer = null;
    function showStatus(message, isError = false) {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.className = isError
            ? "rounded-2xl px-4 py-3 text-xs font-bold bg-rose-50 border border-rose-200 text-rose-800"
            : "rounded-2xl px-4 py-3 text-xs font-bold bg-emerald-50 border border-emerald-200 text-emerald-800";
        clearTimeout(statusTimer);
        statusTimer = setTimeout(() => {
            statusEl.classList.add("hidden");
        }, 5500);
    }

    function setSubTab(tab) {
        activeSubTab = tab === "classes" ? "classes" : "folders";
        subtabButtons.forEach(btn => {
            const active = btn.dataset.darsSubtab === activeSubTab;
            btn.className = active
                ? "px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer bg-white text-[#0F172A] shadow-sm"
                : "px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-slate-600 hover:text-[#0F172A]";
        });
        paneFolders.classList.toggle("hidden", activeSubTab !== "folders");
        paneClasses.classList.toggle("hidden", activeSubTab !== "classes");
    }

    function getFolderClassCount(folderId) {
        return classes.filter(c => c.categoryId === folderId).length;
    }

    function suggestNextOrder(folderId) {
        if (!folderId) return 1;
        const folderClasses = classes.filter(c => c.categoryId === folderId);
        if (folderClasses.length === 0) return 1;
        const maxOrder = folderClasses.reduce((max, c) => Math.max(max, Number(c.order) || 0), 0);
        return maxOrder + 1;
    }

    function updateUrlPreview() {
        const rawUrl = classUrlInput.value.trim();
        const detected = detectDarsLinkType(rawUrl, classLinkTypeSelect.value);
        if (!rawUrl) {
            classUrlPreview.classList.add("hidden");
            classUrlPreview.innerHTML = "";
            return;
        }
        const ytId = extractYouTubeVideoId(rawUrl);
        if (detected === "youtube" && ytId) {
            classUrlPreview.classList.remove("hidden");
            classUrlPreview.innerHTML = `
                <img src="https://i.ytimg.com/vi/${escapeHtml(ytId)}/mqdefault.jpg" alt="YouTube preview" class="w-24 h-14 object-cover rounded-lg border border-slate-200 shrink-0" referrerpolicy="no-referrer">
                <div class="min-w-0">
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-red-700 text-[10px] font-bold">YouTube Detected</span>
                    <p class="text-[11px] font-mono text-slate-500 mt-1 truncate">Video ID: ${escapeHtml(ytId)}</p>
                </div>
            `;
            const previewImg = classUrlPreview.querySelector("img");
            if (previewImg) {
                previewImg.addEventListener("error", () => {
                    previewImg.classList.add("hidden");
                }, { once: true });
            }
        } else if (detected === "telegram" || isTelegramUrl(rawUrl)) {
            classUrlPreview.classList.remove("hidden");
            classUrlPreview.innerHTML = `
                <div class="w-11 h-11 rounded-xl bg-sky-100 text-[#0284C7] flex items-center justify-center shrink-0">
                    <svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor"><path d="M21.9 4.6c.2-.9-.6-1.6-1.4-1.3L2.8 10.2c-.9.3-.9 1.6 0 1.9l4.5 1.5 1.7 5.3c.3.8 1.3 1 1.9.4l2.5-2.4 4.6 3.4c.8.6 1.8.1 2-.8l1.9-14.9ZM9.5 13.8l-.6 3.4-1.1-3.6 9.3-6.2-7.6 6.4Z"/></svg>
                </div>
                <div class="min-w-0">
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 text-[#0284C7] text-[10px] font-bold">Telegram Link Detected</span>
                    <p class="text-[11px] text-slate-500 mt-1 truncate">${escapeHtml(rawUrl)}</p>
                </div>
            `;
        } else {
            classUrlPreview.classList.remove("hidden");
            classUrlPreview.innerHTML = `
                <p class="text-xs text-slate-500 font-medium">Enter a valid <strong>YouTube</strong> (youtube.com / youtu.be) or <strong>Telegram</strong> (t.me) link for automatic thumbnail &amp; badge detection.</p>
            `;
        }
    }

    function resetFolderForm() {
        editingFolderId = "";
        folderEditingInput.value = "";
        folderForm.reset();
        folderOrderInput.value = String((folders.length + 1) * 10);
        folderColorInput.value = "#0284C7";
        folderVisibleInput.checked = true;
        folderEditBanner.classList.add("hidden");
        folderFormHeading.textContent = "Create New Category / Folder";
        folderSubmitBtn.textContent = "Save Folder";
    }

    function resetClassForm({ keepFolder = false } = {}) {
        const previousFolder = classFolderSelect.value;
        editingClassId = "";
        classEditingInput.value = "";
        classForm.reset();
        if (keepFolder && previousFolder) {
            classFolderSelect.value = previousFolder;
        } else if (activeClassFolderFilter !== "ALL") {
            classFolderSelect.value = activeClassFolderFilter;
        }
        classLinkTypeSelect.value = "auto";
        classVisibleInput.checked = true;
        classOrderInput.value = String(suggestNextOrder(classFolderSelect.value));
        classEditBanner.classList.add("hidden");
        classFormHeading.textContent = "Add New Class to Folder";
        classSubmitBtn.textContent = "Save Class";
        updateUrlPreview();
    }

    function syncFolderDropdowns() {
        const prevSelected = classFolderSelect.value;
        classFolderSelect.innerHTML = `<option value="">Select a folder...</option>` +
            folders.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.title)}</option>`).join("");
        if (prevSelected && folders.some(f => f.id === prevSelected)) {
            classFolderSelect.value = prevSelected;
        } else if (activeClassFolderFilter !== "ALL" && folders.some(f => f.id === activeClassFolderFilter)) {
            classFolderSelect.value = activeClassFolderFilter;
        } else if (folders.length === 1) {
            classFolderSelect.value = folders[0].id;
        }

        const prevFilter = classFilterSelect.value || activeClassFolderFilter;
        classFilterSelect.innerHTML = `<option value="ALL">All Folders (${classes.length})</option>` +
            folders.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.title)} (${getFolderClassCount(f.id)})</option>`).join("");
        if (prevFilter === "ALL" || folders.some(f => f.id === prevFilter)) {
            classFilterSelect.value = prevFilter;
            activeClassFolderFilter = prevFilter;
        } else {
            classFilterSelect.value = "ALL";
            activeClassFolderFilter = "ALL";
        }
    }

    function renderFolders() {
        folderCountBadge.textContent = `${folders.length} Folder${folders.length === 1 ? "" : "s"}`;
        classCountBadge.textContent = `${classes.length} Class${classes.length === 1 ? "" : "es"}`;
        if (tabBadge) tabBadge.textContent = String(folders.length);

        if (folders.length === 0) {
            foldersListEl.innerHTML = `
                <div class="col-span-full rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-1">
                    <p class="text-sm font-bold text-slate-700">No Dars folders yet</p>
                    <p class="text-xs text-slate-500">Create your first series above (e.g. Khulasa, Tazkiya, Tafseer).</p>
                </div>`;
            return;
        }

        foldersListEl.innerHTML = folders.map(folder => {
            const count = getFolderClassCount(folder.id);
            const accent = sanitizeColor(folder.accentColor || "", "#0284C7");
            return `
                <article class="rounded-2xl border border-slate-200 bg-white dark:bg-[#0F172A] dark:border-white/10 p-4 flex flex-col gap-3 shadow-xs">
                    <div class="flex items-start gap-3">
                        ${folder.coverUrl
                            ? `<img src="${escapeHtml(folder.coverUrl)}" alt="${escapeHtml(folder.title)}" class="w-14 h-14 rounded-xl object-cover shrink-0 border border-slate-200" referrerpolicy="no-referrer">`
                            : `<div class="w-14 h-14 rounded-xl shrink-0 flex items-center justify-center text-white font-black" style="background:${escapeHtml(accent)}">
                                   <svg class="w-7 h-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>
                               </div>`}
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2 flex-wrap">
                                <h4 class="text-sm font-extrabold text-[#0F172A] dark:text-white truncate">${escapeHtml(folder.title)}</h4>
                                ${folder.visible === false ? `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">Hidden</span>` : ""}
                            </div>
                            ${folder.speaker ? `<p class="text-[11px] font-semibold text-[#0284C7] truncate mt-0.5">${escapeHtml(folder.speaker)}</p>` : ""}
                            ${folder.description ? `<p class="text-[11px] text-slate-500 line-clamp-2 mt-1">${escapeHtml(folder.description)}</p>` : ""}
                            <div class="flex items-center gap-2 mt-2 text-[10px] font-bold text-slate-500">
                                <span class="px-2 py-0.5 rounded-full bg-sky-50 text-sky-800">${count} Class${count === 1 ? "" : "es"}</span>
                                <span>Order: ${folder.order}</span>
                            </div>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-white/10">
                        <button type="button" data-folder-open="${escapeHtml(folder.id)}" class="flex-1 py-1.5 px-3 rounded-xl bg-sky-50 hover:bg-sky-100 text-[#0369A1] text-xs font-bold cursor-pointer">
                            Classes (${count})
                        </button>
                        <button type="button" data-folder-edit="${escapeHtml(folder.id)}" class="py-1.5 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer">
                            Edit
                        </button>
                        <button type="button" data-folder-delete="${escapeHtml(folder.id)}" class="py-1.5 px-3 rounded-xl border border-rose-200 hover:bg-rose-50 text-rose-600 text-xs font-bold cursor-pointer">
                            Delete
                        </button>
                    </div>
                </article>
            `;
        }).join("");
    }

    function renderClasses() {
        const filtered = activeClassFolderFilter === "ALL"
            ? classes
            : classes.filter(c => c.categoryId === activeClassFolderFilter);
        const folderMap = new Map(folders.map(f => [f.id, f]));

        if (filtered.length === 0) {
            classesListEl.innerHTML = `
                <div class="rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-1">
                    <p class="text-sm font-bold text-slate-700">No classes found</p>
                    <p class="text-xs text-slate-500">${folders.length === 0 ? "Create a folder first in the Folders tab." : "Add a YouTube or Telegram class using the form above."}</p>
                </div>`;
            return;
        }

        classesListEl.innerHTML = filtered.map(item => {
            const folder = folderMap.get(item.categoryId);
            const isYT = item.linkType === "youtube" && item.youtubeId;
            const isTG = item.linkType === "telegram" || isTelegramUrl(item.url);
            const openUrl = getDarsExternalPlayUrl(item);
            return `
                <article class="rounded-2xl border border-slate-200 bg-white dark:bg-[#0F172A] dark:border-white/10 p-3.5 flex items-center gap-3 shadow-xs">
                    ${isYT
                        ? `<img src="https://i.ytimg.com/vi/${escapeHtml(item.youtubeId)}/mqdefault.jpg" alt="" class="w-20 h-14 rounded-xl object-cover shrink-0 border border-slate-200" referrerpolicy="no-referrer">`
                        : `<div class="w-12 h-12 rounded-xl shrink-0 flex items-center justify-center ${isTG ? "bg-sky-50 text-[#0284C7]" : "bg-slate-100 text-slate-600"}">
                               ${isTG
                                   ? `<svg class="w-6 h-6" viewBox="0 0 24 24" fill="currentColor"><path d="M21.9 4.6c.2-.9-.6-1.6-1.4-1.3L2.8 10.2c-.9.3-.9 1.6 0 1.9l4.5 1.5 1.7 5.3c.3.8 1.3 1 1.9.4l2.5-2.4 4.6 3.4c.8.6 1.8.1 2-.8l1.9-14.9ZM9.5 13.8l-.6 3.4-1.1-3.6 9.3-6.2-7.6 6.4Z"/></svg>`
                                   : `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`}
                           </div>`}
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap mb-0.5">
                            <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] font-bold">Part ${item.order}</span>
                            <span class="px-2 py-0.5 rounded-md text-[10px] font-bold ${isYT ? "bg-red-50 text-red-700" : (isTG ? "bg-sky-50 text-[#0284C7]" : "bg-slate-100 text-slate-600")}">
                                ${isYT ? "YouTube" : (isTG ? "Telegram" : "Link")}
                            </span>
                            ${folder ? `<span class="text-[10px] font-bold text-[#0369A1]">${escapeHtml(folder.title)}</span>` : ""}
                            ${item.visible === false ? `<span class="text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">Draft</span>` : ""}
                        </div>
                        <h4 class="text-sm font-bold text-[#0F172A] dark:text-white truncate">${escapeHtml(item.title)}</h4>
                        ${item.note || item.speaker
                            ? `<p class="text-[11px] text-slate-500 truncate">${escapeHtml([item.speaker, item.note].filter(Boolean).join(" · "))}</p>`
                            : ""}
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        ${openUrl ? `<a href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer" class="py-1.5 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold">Open</a>` : ""}
                        <button type="button" data-class-edit="${escapeHtml(item.id)}" class="py-1.5 px-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-[11px] font-bold cursor-pointer">Edit</button>
                        <button type="button" data-class-delete="${escapeHtml(item.id)}" class="py-1.5 px-2.5 rounded-xl border border-rose-200 hover:bg-rose-50 text-rose-600 text-[11px] font-bold cursor-pointer">Delete</button>
                    </div>
                </article>
            `;
        }).join("");
    }

    async function refreshData({ forceRefresh = true } = {}) {
        try {
            const result = await fetchDarsData({ forceRefresh, includeHidden: true });
            folders = result.folders || [];
            classes = result.classes || [];
            syncFolderDropdowns();
            renderFolders();
            renderClasses();
            if (!editingClassId) {
                classOrderInput.value = String(suggestNextOrder(classFolderSelect.value));
            }
            if (result.error) {
                showStatus(`Loaded cached data (sync warning: ${result.error.message || result.error})`, true);
            }
        } catch (err) {
            console.error("[Admin Darses] Load error:", err);
            showStatus("Could not load Darses data. Please check your connection.", true);
        }
    }

    // Event bindings
    subtabButtons.forEach(btn => {
        btn.addEventListener("click", () => setSubTab(btn.dataset.darsSubtab));
    });

    root.querySelector("#dars-refresh-btn").addEventListener("click", () => {
        clearDarsCache();
        refreshData({ forceRefresh: true });
    });

    root.querySelectorAll("[data-dars-color]").forEach(btn => {
        btn.addEventListener("click", () => {
            folderColorInput.value = btn.dataset.darsColor;
        });
    });

    root.querySelector("#dars-folder-cancel-edit").addEventListener("click", resetFolderForm);
    root.querySelector("#dars-folder-reset-btn").addEventListener("click", resetFolderForm);

    root.querySelector("#dars-class-cancel-edit").addEventListener("click", () => resetClassForm({ keepFolder: true }));
    root.querySelector("#dars-class-reset-btn").addEventListener("click", () => resetClassForm({ keepFolder: true }));

    classUrlInput.addEventListener("input", updateUrlPreview);
    classLinkTypeSelect.addEventListener("change", updateUrlPreview);
    classFolderSelect.addEventListener("change", () => {
        if (!editingClassId) {
            classOrderInput.value = String(suggestNextOrder(classFolderSelect.value));
        }
    });
    classFilterSelect.addEventListener("change", () => {
        activeClassFolderFilter = classFilterSelect.value;
        renderClasses();
    });

    // Save / Update Folder (STRICT updateDoc on edit)
    folderForm.addEventListener("submit", async event => {
        event.preventDefault();
        const title = folderTitleInput.value.trim();
        if (!title) {
            showStatus("Please enter a folder title (e.g. Khulasa).", true);
            folderTitleInput.focus();
            return;
        }
        const coverRaw = folderCoverInput.value.trim();
        const coverUrl = coverRaw ? sanitizeImageUrl(coverRaw) : "";
        if (coverRaw && (!coverUrl || /^data:/i.test(coverUrl))) {
            showStatus("Please enter a valid HTTPS cover image URL (no base64 data URIs).", true);
            folderCoverInput.focus();
            return;
        }

        const payload = {
            kind: DARS_FOLDER_KIND,
            isDarsFolder: true,
            title,
            name: title,
            description: folderDescInput.value.trim(),
            speaker: folderSpeakerInput.value.trim(),
            coverUrl: coverUrl || "",
            accentColor: sanitizeColor(folderColorInput.value, "#0284C7"),
            order: Number.parseInt(folderOrderInput.value, 10) || 0,
            visible: folderVisibleInput.checked,
            updatedAt: new Date().toISOString()
        };

        folderSubmitBtn.disabled = true;
        try {
            if (editingFolderId) {
                // STRICT: Update the existing Firestore document — never duplicate
                await updateDoc(doc(db, "categories", editingFolderId), payload);
                showStatus(`Folder "${title}" updated.`);
            } else {
                const existingIds = new Set(folders.map(f => f.id));
                const newId = buildDarsFolderId(title, existingIds);
                await setDoc(doc(db, "categories", newId), {
                    ...payload,
                    slug: buildDarsFolderSlug(title),
                    createdAt: new Date().toISOString()
                });
                showStatus(`Folder "${title}" created.`);
            }
            clearDarsCache();
            await refreshData({ forceRefresh: true });
            resetFolderForm();
        } catch (error) {
            console.error("[Admin Darses] Save folder failed:", error);
            showStatus(getAdminWriteErrorMessage(error, "Saving folder"), true);
        } finally {
            folderSubmitBtn.disabled = false;
        }
    });

    // Folder list actions
    foldersListEl.addEventListener("click", async event => {
        const btn = event.target.closest("button");
        if (!btn) return;
        const openId = btn.dataset.folderOpen;
        const editId = btn.dataset.folderEdit;
        const deleteId = btn.dataset.folderDelete;

        if (openId) {
            activeClassFolderFilter = openId;
            classFilterSelect.value = openId;
            classFolderSelect.value = openId;
            if (!editingClassId) {
                classOrderInput.value = String(suggestNextOrder(openId));
            }
            setSubTab("classes");
            renderClasses();
            return;
        }

        if (editId) {
            const folder = folders.find(f => f.id === editId);
            if (!folder) return;
            editingFolderId = folder.id;
            folderEditingInput.value = folder.id;
            folderTitleInput.value = folder.title;
            folderSpeakerInput.value = folder.speaker || "";
            folderDescInput.value = folder.description || "";
            folderCoverInput.value = folder.coverUrl || "";
            folderOrderInput.value = String(folder.order ?? 10);
            folderColorInput.value = sanitizeColor(folder.accentColor || "", "#0284C7");
            folderVisibleInput.checked = folder.visible !== false;
            folderEditName.textContent = folder.title;
            folderEditDocId.textContent = `(${folder.id})`;
            folderEditBanner.classList.remove("hidden");
            folderFormHeading.textContent = "Edit Existing Folder";
            folderSubmitBtn.textContent = "Update Folder";
            folderForm.scrollIntoView({ behavior: "smooth", block: "start" });
            folderTitleInput.focus();
            return;
        }

        if (deleteId) {
            const folder = folders.find(f => f.id === deleteId);
            if (!folder) return;
            const linkedClasses = classes.filter(c => c.categoryId === deleteId);
            const message = linkedClasses.length > 0
                ? `Delete folder "${folder.title}" AND all ${linkedClasses.length} class${linkedClasses.length === 1 ? "" : "es"} inside it?`
                : `Delete the empty folder "${folder.title}"?`;
            if (!window.confirm(message)) return;

            btn.disabled = true;
            try {
                if (linkedClasses.length > 0) {
                    const batch = writeBatch(db);
                    linkedClasses.forEach(cls => batch.delete(doc(db, "articles", cls.id)));
                    batch.delete(doc(db, "categories", deleteId));
                    await batch.commit();
                } else {
                    await deleteDoc(doc(db, "categories", deleteId));
                }
                if (editingFolderId === deleteId) resetFolderForm();
                clearDarsCache();
                await refreshData({ forceRefresh: true });
                showStatus(`Folder "${folder.title}" deleted.`);
            } catch (error) {
                console.error("[Admin Darses] Delete folder failed:", error);
                showStatus(getAdminWriteErrorMessage(error, "Deleting folder"), true);
            } finally {
                btn.disabled = false;
            }
        }
    });

    // Save / Update Class (STRICT updateDoc on edit)
    classForm.addEventListener("submit", async event => {
        event.preventDefault();
        const folderId = classFolderSelect.value.trim();
        const title = classTitleInput.value.trim();
        const rawUrl = classUrlInput.value.trim();
        const safeUrl = sanitizeDarsUrl(rawUrl);

        if (!folderId) {
            showStatus("Please select a Category / Folder first.", true);
            classFolderSelect.focus();
            return;
        }
        if (!title) {
            showStatus("Please enter a class title.", true);
            classTitleInput.focus();
            return;
        }
        if (!safeUrl) {
            showStatus("Please enter a valid YouTube or Telegram URL (starting with https:// or tg://).", true);
            classUrlInput.focus();
            return;
        }

        const linkType = detectDarsLinkType(safeUrl, classLinkTypeSelect.value);
        const ytId = extractYouTubeVideoId(safeUrl);
        const isPublished = classVisibleInput.checked;

        const payload = {
            type: DARS_CLASS_TYPE,
            isDarsClass: true,
            category: "DARS",
            categoryId: folderId,
            folderId,
            title,
            order: Number.parseInt(classOrderInput.value, 10) || 1,
            linkType: ytId ? "youtube" : (isTelegramUrl(safeUrl) ? "telegram" : linkType),
            url: safeUrl,
            videoUrl: ytId ? safeUrl : "",
            youtubeUrl: ytId ? safeUrl : "",
            telegramUrl: (linkType === "telegram" || isTelegramUrl(safeUrl)) ? safeUrl : "",
            externalUrl: safeUrl,
            speaker: classSpeakerInput.value.trim(),
            note: classNoteInput.value.trim(),
            status: isPublished ? "published" : "draft",
            visible: isPublished,
            content: safeUrl,
            updatedAt: serverTimestamp()
        };

        classSubmitBtn.disabled = true;
        try {
            if (editingClassId) {
                // STRICT: Update existing Firestore doc — never duplicate
                await updateDoc(doc(db, "articles", editingClassId), payload);
                showStatus(`Class "${title}" updated.`);
            } else {
                await addDoc(collection(db, "articles"), {
                    ...payload,
                    createdAt: serverTimestamp()
                });
                showStatus(`Class "${title}" added.`);
            }
            clearDarsCache();
            await refreshData({ forceRefresh: true });
            resetClassForm({ keepFolder: true });
        } catch (error) {
            console.error("[Admin Darses] Save class failed:", error);
            showStatus(getAdminWriteErrorMessage(error, "Saving class"), true);
        } finally {
            classSubmitBtn.disabled = false;
        }
    });

    // Class list actions
    classesListEl.addEventListener("click", async event => {
        const btn = event.target.closest("button");
        if (!btn) return;
        const editId = btn.dataset.classEdit;
        const deleteId = btn.dataset.classDelete;

        if (editId) {
            const cls = classes.find(c => c.id === editId);
            if (!cls) return;
            editingClassId = cls.id;
            classEditingInput.value = cls.id;
            classFolderSelect.value = cls.categoryId;
            classOrderInput.value = String(cls.order ?? 1);
            classTitleInput.value = cls.title;
            classUrlInput.value = cls.url || "";
            classLinkTypeSelect.value = cls.linkType === "youtube" || cls.linkType === "telegram" ? cls.linkType : "auto";
            classSpeakerInput.value = cls.speaker || "";
            classNoteInput.value = cls.note || "";
            classVisibleInput.checked = cls.visible !== false && cls.status !== "draft";
            classEditTitle.textContent = cls.title;
            classEditDocId.textContent = `(${cls.id.slice(0, 8)}…)`;
            classEditBanner.classList.remove("hidden");
            classFormHeading.textContent = "Edit Existing Class";
            classSubmitBtn.textContent = "Update Class";
            updateUrlPreview();
            classForm.scrollIntoView({ behavior: "smooth", block: "start" });
            classTitleInput.focus();
            return;
        }

        if (deleteId) {
            const cls = classes.find(c => c.id === deleteId);
            if (!cls) return;
            if (!window.confirm(`Delete class "${cls.title}"?`)) return;
            btn.disabled = true;
            try {
                await deleteDoc(doc(db, "articles", deleteId));
                if (editingClassId === deleteId) resetClassForm({ keepFolder: true });
                clearDarsCache();
                await refreshData({ forceRefresh: true });
                showStatus(`Class "${cls.title}" deleted.`);
            } catch (error) {
                console.error("[Admin Darses] Delete class failed:", error);
                showStatus(getAdminWriteErrorMessage(error, "Deleting class"), true);
            } finally {
                btn.disabled = false;
            }
        }
    });

    await refreshData({ forceRefresh: true });
}
