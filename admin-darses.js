/**
 * WUAS — Admin Panel Manager for Darses (`dars_categories` & `dars_classes`)
 *
 * Features:
 * - Dedicated collections matching firestore.rules (`dars_categories`, `dars_classes`).
 * - Categories: create/edit/delete, slug, description, cover upload via Vercel Blob (/api/upload-image),
 *   accent color, Move Up / Move Down reorder, publish/draft toggle, class count, Preview button.
 * - Deleting a category with classes shows an exact count and requires typing the exact category name.
 * - Classes: single & bulk add (`title | link`), HTTPS-only URL validation, HTML stripping,
 *   auto linkType detection (`youtube` / `telegram` / `link`), Move Up / Move Down reorder,
 *   publish/draft toggle, edit, delete with confirmation, and "Move to another category".
 */

import { collection, db, doc, serverTimestamp, writeBatch } from "./firebase-config.js";
import { addDoc, deleteDoc, getAdminWriteErrorMessage, setDoc, updateDoc } from "./js/admin-write-guard.js";
import { assertApprovedAdmin } from "./js/admin-actions.js";
import { resizeImageToJpegBlob, uploadImageViaServerApi } from "./js/admin-storage-images.js";
import {
    DARS_ACCENT_PRESETS,
    DARS_CATEGORIES_COLLECTION,
    DARS_CLASSES_COLLECTION,
    buildDarsFolderId,
    buildDarsFolderSlug,
    clearDarsCache,
    fetchDarsData,
    sortDarsClasses,
    sortDarsFolders
} from "./js/dars-store.js";
import {
    MAX_MEDIA_DESC_LEN,
    MAX_MEDIA_TITLE_LEN,
    detectMediaLinkType,
    parseBulkMediaLines,
    parseYouTubeUrl,
    sanitizeHttpsUrl,
    stripHtmlAndControl
} from "./js/media-utils.js";
import { sanitizeColor } from "./schema-validator.js";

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
    let pendingDeleteFolder = null;

    root.innerHTML = `
        <div class="space-y-6">
            <header class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                <div class="flex items-center gap-3">
                    <div class="w-11 h-11 rounded-2xl bg-sky-50 text-[#0B6E8A] flex items-center justify-center shrink-0" aria-hidden="true">
                        <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 8l10 5 10-5-10-5Z"/><path d="M6 10.5V16c0 1.8 2.7 3 6 3s6-1.2 6-3v-5.5"/></svg>
                    </div>
                    <div>
                        <h2 class="text-xl font-black text-[#0F172A] dark:text-white">Darses Manager</h2>
                        <p class="text-xs text-slate-500 dark:text-slate-400">Manage Dars cover frames (via Vercel Blob) and manually ordered classes/links (1, 2, 3…).</p>
                    </div>
                </div>
                <div class="flex items-center gap-2 text-xs font-bold">
                    <span id="dars-admin-folder-count" class="px-3 py-1 rounded-full bg-sky-50 text-[#0B6E8A] border border-sky-200 tabular-nums">0 Categories</span>
                    <span id="dars-admin-class-count" class="px-3 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200 tabular-nums">0 Classes</span>
                    <a href="index.html#darses" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-200 dark:border-white/15 text-xs font-bold text-[#0B6E8A] inline-flex items-center">Preview</a>
                </div>
            </header>

            <div class="inline-flex p-1 rounded-2xl bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 gap-1">
                <button type="button" data-dars-subtab="folders" class="min-h-[44px] px-4 rounded-xl text-xs font-bold transition cursor-pointer bg-white text-[#0F172A] shadow-sm">Categories (Cover Frames)</button>
                <button type="button" data-dars-subtab="classes" class="min-h-[44px] px-4 rounded-xl text-xs font-bold transition cursor-pointer text-slate-600 hover:text-[#0F172A]">Classes &amp; Links</button>
            </div>

            <div id="dars-admin-status" class="hidden rounded-2xl px-4 py-3 text-xs font-bold" role="status" aria-live="polite"></div>

            <!-- ═══ SUB-TAB 1: CATEGORIES ═══ -->
            <section id="dars-pane-folders" class="space-y-6">
                <form id="dars-folder-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <div id="dars-folder-edit-banner" class="hidden p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                        <span>Editing category: <strong id="dars-folder-edit-name"></strong></span>
                        <button type="button" id="dars-folder-cancel-edit" class="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-rose-700 cursor-pointer">Cancel</button>
                    </div>

                    <div class="flex items-center justify-between flex-wrap gap-3">
                        <h3 id="dars-folder-form-heading" class="text-sm font-black text-[#0F172A] dark:text-white">New Category</h3>
                        <select id="dars-folder-status" class="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                            <option value="published">Published</option>
                            <option value="draft">Draft</option>
                        </select>
                    </div>

                    <div class="grid grid-cols-1 lg:grid-cols-[1fr_170px] gap-5 items-start">
                        <div class="space-y-4">
                            <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300 sm:col-span-2">
                                    <span>Title *</span>
                                    <input type="text" id="dars-folder-title" maxlength="${MAX_MEDIA_TITLE_LEN}" required placeholder="e.g. ഖുലാസ, തസ്കിയ, തഫ്സീർ" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]">
                                </label>
                                <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                    <span>Order (1 = first)</span>
                                    <input type="number" id="dars-folder-order" min="0" step="1" placeholder="1" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold tabular-nums outline-none focus:border-[#0B6E8A]">
                                </label>
                            </div>

                            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                    <span>Slug (Optional)</span>
                                    <input type="text" id="dars-folder-slug" maxlength="120" placeholder="auto-generated from title" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-mono text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]">
                                </label>
                                <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                    <span>Fallback Tile Color</span>
                                    <select id="dars-folder-accent" class="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                                        ${DARS_ACCENT_PRESETS.map(p => `<option value="${escapeHtml(p.hex)}">${escapeHtml(p.label)}</option>`).join("")}
                                    </select>
                                </label>
                            </div>

                            <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                <span>Short Description (shown inside Level 2 detail view)</span>
                                <textarea id="dars-folder-desc" rows="2" maxlength="${MAX_MEDIA_DESC_LEN}" placeholder="Brief summary of this series..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-normal text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]"></textarea>
                            </label>

                            <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                                <span>Cover Image (Upload via Vercel Blob or HTTPS URL)</span>
                                <div class="flex flex-col sm:flex-row gap-2">
                                    <input type="url" id="dars-folder-cover" placeholder="https://..." class="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]">
                                    <label class="min-h-[44px] px-4 rounded-xl bg-white dark:bg-white/10 border border-slate-300 text-xs font-bold text-[#0B6E8A] inline-flex items-center justify-center cursor-pointer shrink-0 hover:border-[#0B6E8A]">
                                        <span id="dars-cover-upload-label">Upload Image</span>
                                        <input type="file" id="dars-folder-cover-file" accept="image/jpeg,image/png,image/webp,image/gif" class="hidden">
                                    </label>
                                </div>
                            </label>
                        </div>

                        <!-- Live Rounded-Square Frame Preview -->
                        <div class="w-full max-w-[170px] mx-auto lg:mx-0 space-y-2">
                            <p class="text-[10px] font-bold uppercase tracking-wider text-slate-500 text-center">Card Preview</p>
                            <div id="dars-folder-preview-box" class="w-full aspect-square rounded-[18px] overflow-hidden shadow-sm border border-slate-200 flex items-center justify-center text-white" style="background:${escapeHtml(DARS_ACCENT_PRESETS[0].hex)}">
                                <img id="dars-folder-preview-img" src="" alt="Cover preview" class="hidden w-full h-full object-cover" referrerpolicy="no-referrer">
                                <svg id="dars-folder-preview-placeholder" class="w-10 h-10 opacity-90" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>
                            </div>
                            <p id="dars-folder-preview-title" class="text-xs font-bold text-[#0F172A] dark:text-white text-center leading-snug line-clamp-2">Dars Title</p>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-3">
                        <button type="submit" id="dars-folder-save-btn" class="min-h-[44px] px-6 rounded-xl bg-[#0F172A] hover:bg-[#0B6E8A] text-white text-xs font-bold cursor-pointer">Save Category</button>
                        <button type="button" id="dars-folder-reset-btn" class="min-h-[44px] px-4 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer">Clear</button>
                    </div>
                </form>

                <div id="dars-folders-sort-preview" class="hidden rounded-2xl bg-sky-50/70 dark:bg-white/5 border border-sky-200/80 dark:border-white/10 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-200"></div>

                <div id="dars-folders-list" class="space-y-3"></div>
            </section>

            <!-- ═══ SUB-TAB 2: CLASSES ═══ -->
            <section id="dars-pane-classes" class="hidden space-y-6">
                <form id="dars-class-form" class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 sm:p-6 space-y-4" novalidate>
                    <div id="dars-class-edit-banner" class="hidden p-3.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 text-xs text-amber-900 font-bold">
                        <span>Editing class: <strong id="dars-class-edit-name"></strong></span>
                        <button type="button" id="dars-class-cancel-edit" class="min-h-[36px] px-3 rounded-xl bg-white border border-amber-300 text-rose-700 cursor-pointer">Cancel</button>
                    </div>

                    <div class="flex items-center justify-between flex-wrap gap-3">
                        <h3 id="dars-class-form-heading" class="text-sm font-black text-[#0F172A] dark:text-white">Add Class</h3>
                        <select id="dars-class-status" class="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                            <option value="published">Published</option>
                            <option value="draft">Draft</option>
                        </select>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Category *</span>
                            <select id="dars-class-category" required class="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold"></select>
                        </label>
                        <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                            <span>Order</span>
                            <input type="number" id="dars-class-order" min="0" step="1" placeholder="1" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold tabular-nums outline-none focus:border-[#0B6E8A]">
                        </label>
                    </div>

                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Class Title *</span>
                        <input type="text" id="dars-class-title" maxlength="${MAX_MEDIA_TITLE_LEN}" required placeholder="e.g. ക്ലാസ് 1 — ആമുഖം" class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-semibold text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]">
                    </label>

                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span class="flex items-center justify-between gap-2">
                            <span>HTTPS Link (YouTube, Playlist, Telegram, or Web) *</span>
                            <span id="dars-class-detected-type" class="text-[10px] font-bold uppercase text-slate-500"></span>
                        </span>
                        <input type="url" id="dars-class-url" required placeholder="https://youtu.be/... or https://t.me/..." class="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-medium text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]">
                    </label>

                    <label class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Short Description (Optional)</span>
                        <textarea id="dars-class-desc" rows="2" maxlength="${MAX_MEDIA_DESC_LEN}" placeholder="Optional note about this class..." class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-sm font-normal text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]"></textarea>
                    </label>

                    <div class="flex flex-wrap items-center gap-3">
                        <button type="submit" id="dars-class-save-btn" class="min-h-[44px] px-6 rounded-xl bg-[#0F172A] hover:bg-[#0B6E8A] text-white text-xs font-bold cursor-pointer">Save Class</button>
                        <button type="button" id="dars-class-reset-btn" class="min-h-[44px] px-4 rounded-xl bg-white border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer">Clear</button>
                    </div>
                </form>

                <!-- Bulk Class Add -->
                <details class="bg-slate-50 dark:bg-white/5 border border-slate-200 dark:border-white/10 rounded-3xl p-5 space-y-3">
                    <summary class="text-sm font-black text-[#0F172A] dark:text-white cursor-pointer select-none">Bulk Add Classes (one per line)</summary>
                    <div class="space-y-3 pt-3">
                        <p class="text-xs text-slate-500">Use <code>Title | https://...</code> or paste one HTTPS link per line (YouTube / Telegram / Web).</p>
                        <textarea id="dars-bulk-textarea" rows="5" placeholder="ക്ലാസ് 1 | https://youtu.be/...&#10;ക്ലാസ് 2 | https://t.me/channel/45" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-mono text-[#0F172A] dark:text-white outline-none focus:border-[#0B6E8A]"></textarea>
                        <div class="flex flex-wrap items-center gap-3">
                            <select id="dars-bulk-category" class="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold"></select>
                            <select id="dars-bulk-status" class="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold">
                                <option value="published">Published</option>
                                <option value="draft">Draft</option>
                            </select>
                            <button type="button" id="dars-bulk-submit-btn" class="min-h-[44px] px-5 rounded-xl bg-[#0B6E8A] hover:bg-[#08556B] text-white text-xs font-bold cursor-pointer">Import Classes</button>
                        </div>
                        <div id="dars-bulk-report" class="hidden space-y-1 text-xs rounded-2xl border border-slate-200 bg-white dark:bg-[#0F172A] p-3 max-h-56 overflow-y-auto"></div>
                    </div>
                </details>

                <div class="flex items-center gap-3">
                    <label class="text-xs font-bold text-slate-600">Filter by Category:</label>
                    <select id="dars-classes-filter" class="min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white dark:bg-[#0F172A] text-xs font-bold flex-1 sm:flex-none"></select>
                </div>

                <div id="dars-classes-sort-preview" class="hidden rounded-2xl bg-sky-50/70 dark:bg-white/5 border border-sky-200/80 dark:border-white/10 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-200"></div>

                <div id="dars-classes-list" class="space-y-3"></div>
            </section>

            <!-- Safe Delete Category Confirmation Modal -->
            <div id="dars-delete-modal" class="hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="dars-delete-modal-title">
                <div class="w-full max-w-md bg-white dark:bg-[#12141d] rounded-3xl p-6 space-y-4 shadow-2xl border border-rose-200">
                    <h3 id="dars-delete-modal-title" class="text-base font-black text-rose-700">Delete Category?</h3>
                    <p id="dars-delete-modal-body" class="text-xs text-slate-700 dark:text-slate-300 leading-relaxed"></p>
                    <label id="dars-delete-confirm-wrap" class="block space-y-1 text-xs font-bold text-slate-700 dark:text-slate-300">
                        <span>Type the exact category name to confirm:</span>
                        <input type="text" id="dars-delete-confirm-input" class="w-full min-h-[44px] px-3.5 rounded-xl border border-rose-300 bg-white dark:bg-[#0F172A] text-sm font-semibold outline-none">
                    </label>
                    <div class="flex items-center justify-end gap-2 pt-2">
                        <button type="button" id="dars-delete-cancel-btn" class="min-h-[44px] px-4 rounded-xl border border-slate-300 text-xs font-bold cursor-pointer">Cancel</button>
                        <button type="button" id="dars-delete-proceed-btn" disabled class="min-h-[44px] px-5 rounded-xl bg-rose-600 text-white text-xs font-bold disabled:opacity-40 cursor-pointer">Delete Permanently</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    const statusEl = root.querySelector("#dars-admin-status");
    const folderCountBadge = root.querySelector("#dars-admin-folder-count");
    const classCountBadge = root.querySelector("#dars-admin-class-count");
    const paneFolders = root.querySelector("#dars-pane-folders");
    const paneClasses = root.querySelector("#dars-pane-classes");

    const folderForm = root.querySelector("#dars-folder-form");
    const folderEditBanner = root.querySelector("#dars-folder-edit-banner");
    const folderEditName = root.querySelector("#dars-folder-edit-name");
    const folderFormHeading = root.querySelector("#dars-folder-form-heading");
    const folderTitleInput = root.querySelector("#dars-folder-title");
    const folderOrderInput = root.querySelector("#dars-folder-order");
    const folderSlugInput = root.querySelector("#dars-folder-slug");
    const folderDescInput = root.querySelector("#dars-folder-desc");
    const folderCoverInput = root.querySelector("#dars-folder-cover");
    const folderCoverFile = root.querySelector("#dars-folder-cover-file");
    const coverUploadLabel = root.querySelector("#dars-cover-upload-label");
    const folderAccentSelect = root.querySelector("#dars-folder-accent");
    const folderStatusSelect = root.querySelector("#dars-folder-status");
    const folderSaveBtn = root.querySelector("#dars-folder-save-btn");
    const foldersListEl = root.querySelector("#dars-folders-list");
    const foldersSortPreviewEl = root.querySelector("#dars-folders-sort-preview");
    const folderPreviewBox = root.querySelector("#dars-folder-preview-box");
    const folderPreviewImg = root.querySelector("#dars-folder-preview-img");
    const folderPreviewPlaceholder = root.querySelector("#dars-folder-preview-placeholder");
    const folderPreviewTitle = root.querySelector("#dars-folder-preview-title");

    const classForm = root.querySelector("#dars-class-form");
    const classEditBanner = root.querySelector("#dars-class-edit-banner");
    const classEditName = root.querySelector("#dars-class-edit-name");
    const classFormHeading = root.querySelector("#dars-class-form-heading");
    const classCategorySelect = root.querySelector("#dars-class-category");
    const classOrderInput = root.querySelector("#dars-class-order");
    const classTitleInput = root.querySelector("#dars-class-title");
    const classUrlInput = root.querySelector("#dars-class-url");
    const classDescInput = root.querySelector("#dars-class-desc");
    const classStatusSelect = root.querySelector("#dars-class-status");
    const classDetectedType = root.querySelector("#dars-class-detected-type");
    const classSaveBtn = root.querySelector("#dars-class-save-btn");
    const classesFilterSelect = root.querySelector("#dars-classes-filter");
    const classesSortPreviewEl = root.querySelector("#dars-classes-sort-preview");
    const classesListEl = root.querySelector("#dars-classes-list");
    const bulkCategorySelect = root.querySelector("#dars-bulk-category");
    const bulkStatusSelect = root.querySelector("#dars-bulk-status");
    const bulkArea = root.querySelector("#dars-bulk-textarea");
    const bulkBtn = root.querySelector("#dars-bulk-submit-btn");
    const bulkReport = root.querySelector("#dars-bulk-report");

    const deleteModal = root.querySelector("#dars-delete-modal");
    const deleteModalBody = root.querySelector("#dars-delete-modal-body");
    const deleteConfirmInput = root.querySelector("#dars-delete-confirm-input");
    const deleteProceedBtn = root.querySelector("#dars-delete-proceed-btn");
    const deleteCancelBtn = root.querySelector("#dars-delete-cancel-btn");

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

    function countClassesForFolder(folderId) {
        return classes.filter((c) => c.categoryId === folderId).length;
    }

    async function syncFolderClassCount(folderId) {
        if (!folderId) return;
        const folder = folders.find((f) => f.id === folderId);
        if (!folder) return;
        const nextCount = countClassesForFolder(folderId);
        folder.classCount = nextCount;
        try {
            await updateDoc(doc(db, DARS_CATEGORIES_COLLECTION, folderId), {
                classCount: nextCount,
                updatedAt: serverTimestamp()
            });
        } catch (_) {}
    }

    function updateBadgesAndSelects() {
        folderCountBadge.textContent = `${folders.length} Categor${folders.length === 1 ? "y" : "ies"}`;
        classCountBadge.textContent = `${classes.length} Class${classes.length === 1 ? "" : "es"}`;
        const tabBadge = document.getElementById("tab-darses-badge");
        if (tabBadge) tabBadge.textContent = String(folders.length);

        const optsHtml = folders.length
            ? folders.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.title)}</option>`).join("")
            : `<option value="">Create a category first</option>`;

        const prevCat = classCategorySelect.value;
        classCategorySelect.innerHTML = optsHtml;
        if (folders.some((f) => f.id === prevCat)) classCategorySelect.value = prevCat;

        const prevBulk = bulkCategorySelect.value;
        bulkCategorySelect.innerHTML = optsHtml;
        if (folders.some((f) => f.id === prevBulk)) bulkCategorySelect.value = prevBulk;

        const prevFilter = activeClassFolderFilter;
        classesFilterSelect.innerHTML = `<option value="ALL">All Categories (${classes.length})</option>` +
            folders.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.title)} (${countClassesForFolder(f.id)})</option>`).join("");
        if (prevFilter === "ALL" || folders.some((f) => f.id === prevFilter)) {
            classesFilterSelect.value = prevFilter;
        } else {
            activeClassFolderFilter = "ALL";
            classesFilterSelect.value = "ALL";
        }
    }

    function switchSubTab(nextTab) {
        activeSubTab = nextTab;
        root.querySelectorAll("[data-dars-subtab]").forEach((btn) => {
            const active = btn.dataset.darsSubtab === nextTab;
            btn.className = active
                ? "min-h-[44px] px-4 rounded-xl text-xs font-bold transition cursor-pointer bg-white text-[#0F172A] shadow-sm"
                : "min-h-[44px] px-4 rounded-xl text-xs font-bold transition cursor-pointer text-slate-600 hover:text-[#0F172A]";
        });
        paneFolders.classList.toggle("hidden", nextTab !== "folders");
        paneClasses.classList.toggle("hidden", nextTab !== "classes");
    }

    root.querySelectorAll("[data-dars-subtab]").forEach((btn) => {
        btn.addEventListener("click", () => switchSubTab(btn.dataset.darsSubtab));
    });

    function updateFolderFramePreview() {
        const title = folderTitleInput.value.trim() || "Dars Title";
        const cover = sanitizeHttpsUrl(folderCoverInput.value.trim());
        const accent = sanitizeColor(folderAccentSelect.value, DARS_ACCENT_PRESETS[0].hex);
        folderPreviewTitle.textContent = title;
        folderPreviewBox.style.background = accent;
        if (cover) {
            folderPreviewImg.src = cover;
            folderPreviewImg.classList.remove("hidden");
            folderPreviewPlaceholder.classList.add("hidden");
        } else {
            folderPreviewImg.src = "";
            folderPreviewImg.classList.add("hidden");
            folderPreviewPlaceholder.classList.remove("hidden");
        }
    }

    function renderSortPreview(el, sortedItems, label) {
        if (!el) return;
        if (!Array.isArray(sortedItems) || sortedItems.length === 0) {
            el.classList.add("hidden");
            el.innerHTML = "";
            return;
        }
        const preview = sortedItems.slice(0, 8).map((item, idx) => {
            const ord = item.sortOrderSet && Number(item.order) > 0 ? Number(item.order) : (idx + 1);
            return `<span class="inline-flex items-center gap-1 font-semibold"><span class="text-[#0B6E8A] tabular-nums">${ord}.</span><span>${escapeHtml(item.title)}</span></span>`;
        }).join(`<span class="text-slate-400 mx-1">→</span>`);
        const extra = sortedItems.length > 8 ? ` <span class="text-slate-500 font-medium">+${sortedItems.length - 8} more</span>` : "";
        el.innerHTML = `<span class="font-bold text-slate-500 uppercase tracking-wider text-[10px] mr-2">${escapeHtml(label)}:</span>${preview}${extra}`;
        el.classList.remove("hidden");
    }

    function resetFolderForm() {
        editingFolderId = "";
        folderForm.reset();
        folderOrderInput.value = String(folders.length + 1);
        folderStatusSelect.value = "published";
        folderAccentSelect.value = DARS_ACCENT_PRESETS[0].hex;
        folderEditBanner.classList.add("hidden");
        folderFormHeading.textContent = "New Category";
        folderSaveBtn.textContent = "Save Category";
        updateFolderFramePreview();
    }

    function resetClassForm() {
        editingClassId = "";
        const selectedCat = classCategorySelect.value;
        classForm.reset();
        if (selectedCat && folders.some((f) => f.id === selectedCat)) {
            classCategorySelect.value = selectedCat;
        }
        classStatusSelect.value = "published";
        const catCount = classCategorySelect.value ? countClassesForFolder(classCategorySelect.value) : classes.length;
        classOrderInput.value = String(catCount + 1);
        classDetectedType.textContent = "";
        classEditBanner.classList.add("hidden");
        classFormHeading.textContent = "Add Class";
        classSaveBtn.textContent = "Save Class";
    }

    function openDeleteFolderModal(folder) {
        pendingDeleteFolder = folder;
        const count = countClassesForFolder(folder.id);
        deleteModalBody.textContent = count > 0
            ? `Category "${folder.title}" contains ${count} class${count === 1 ? "" : "es"}. Deleting it will permanently remove the category AND all ${count} class${count === 1 ? "" : "es"} inside it.`
            : `Delete category "${folder.title}" permanently?`;
        deleteConfirmInput.value = "";
        deleteProceedBtn.disabled = true;
        deleteModal.classList.remove("hidden");
        deleteConfirmInput.focus();
    }

    function closeDeleteFolderModal() {
        pendingDeleteFolder = null;
        deleteModal.classList.add("hidden");
        deleteConfirmInput.value = "";
    }

    deleteConfirmInput.addEventListener("input", () => {
        if (!pendingDeleteFolder) return;
        deleteProceedBtn.disabled = deleteConfirmInput.value.trim() !== pendingDeleteFolder.title.trim();
    });
    deleteCancelBtn.addEventListener("click", closeDeleteFolderModal);
    deleteProceedBtn.addEventListener("click", async () => {
        if (!pendingDeleteFolder) return;
        if (deleteConfirmInput.value.trim() !== pendingDeleteFolder.title.trim()) return;
        const target = pendingDeleteFolder;
        const folderClasses = classes.filter((c) => c.categoryId === target.id);
        deleteProceedBtn.disabled = true;
        deleteProceedBtn.textContent = "Deleting...";
        try {
            const batch = writeBatch(db);
            batch.delete(doc(db, DARS_CATEGORIES_COLLECTION, target.id));
            folderClasses.forEach((cls) => {
                batch.delete(doc(db, DARS_CLASSES_COLLECTION, cls.id));
            });
            await batch.commit();
            clearDarsCache();
            if (editingFolderId === target.id) resetFolderForm();
            closeDeleteFolderModal();
            showStatus(`Deleted "${target.title}" and ${folderClasses.length} class${folderClasses.length === 1 ? "" : "es"}.`, "success");
            await loadAll();
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to delete category."), "error");
        } finally {
            deleteProceedBtn.textContent = "Delete Permanently";
        }
    });

    // Cover Image Upload -> Vercel Blob (/api/upload-image)
    folderCoverFile.addEventListener("change", async () => {
        const file = folderCoverFile.files?.[0];
        if (!file) return;
        coverUploadLabel.textContent = "Uploading...";
        try {
            const adminUser = await assertApprovedAdmin();
            const idToken = await adminUser.getIdToken();
            const blob = await resizeImageToJpegBlob(file, 960, 0.82);
            const safeSlug = buildDarsFolderSlug(folderTitleInput.value || "dars-cover").replace(/[^a-z0-9-]/g, "") || "cover";
            const uploadPath = `dars-covers/${safeSlug}-${Date.now()}.jpg`;
            const res = await uploadImageViaServerApi({
                file: blob,
                path: uploadPath,
                idToken,
                contentType: "image/jpeg"
            });
            const uploadedUrl = (typeof res === "string" && res.trim())
                ? res.trim()
                : String(
                    res?.url ||
                    res?.downloadUrl ||
                    res?.downloadURL ||
                    res?.blob?.url ||
                    res?.blob?.downloadUrl ||
                    res?.data?.url ||
                    res?.data?.downloadUrl ||
                    res ||
                    ""
                ).trim();
            if (!uploadedUrl || !/^https?:\/\//i.test(uploadedUrl)) {
                throw new Error("Upload did not return a valid URL.");
            }
            folderCoverInput.value = uploadedUrl;
            updateFolderFramePreview();
            showStatus("Cover image uploaded to Vercel Blob.", "success");
        } catch (err) {
            const errorMsg = String(err?.message || err?.error || err || "Cover upload failed.").trim();
            showStatus(errorMsg, "error");
        } finally {
            coverUploadLabel.textContent = "Upload Image";
            folderCoverFile.value = "";
        }
    });

    classUrlInput.addEventListener("input", () => {
        const raw = classUrlInput.value.trim();
        if (!raw) {
            classDetectedType.textContent = "";
            return;
        }
        const detected = detectMediaLinkType(raw);
        if (!detected) {
            classDetectedType.textContent = "Invalid URL (HTTPS required)";
            classDetectedType.className = "text-[10px] font-bold uppercase text-rose-600";
        } else {
            classDetectedType.textContent = detected === "youtube" ? "YouTube" : (detected === "telegram" ? "Telegram" : "HTTPS Link");
            classDetectedType.className = "text-[10px] font-bold uppercase text-emerald-700";
        }
    });

    function renderFoldersList() {
        folders = sortDarsFolders(folders);
        renderSortPreview(foldersSortPreviewEl, folders, "Public order");
        if (folders.length === 0) {
            foldersListEl.innerHTML = `<div class="p-8 text-center rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500">No categories yet. Create your first Dars series above.</div>`;
            return;
        }

        foldersListEl.innerHTML = folders.map((f, idx) => {
            const count = countClassesForFolder(f.id);
            const isPub = f.status === "published";
            const accent = sanitizeColor(f.accentColor, "#0B6E8A");
            const orderVal = Number.isFinite(Number(f.order)) && Number(f.order) > 0 ? Number(f.order) : (idx + 1);
            const previewUrl = `index.html#darses/${encodeURIComponent(f.slug || f.id)}`;
            return `
            <div class="flex flex-col sm:flex-row gap-3 p-4 rounded-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/10 items-stretch sm:items-center">
                <div class="w-14 h-14 rounded-2xl overflow-hidden shrink-0 flex items-center justify-center text-white" style="background:${escapeHtml(accent)}">
                    ${f.coverUrl
                        ? `<img src="${escapeHtml(f.coverUrl)}" alt="${escapeHtml(f.title)}" class="w-full h-full object-cover" referrerpolicy="no-referrer">`
                        : `<svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>`}
                </div>
                <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[10px] font-bold tabular-nums">Order #${orderVal}</span>
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isPub ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">${isPub ? "Published" : "Draft"}</span>
                        <span class="text-[11px] font-bold text-[#0B6E8A] tabular-nums">${count} part${count === 1 ? "" : "s"}</span>
                    </div>
                    <h4 class="text-sm font-bold text-[#0F172A] dark:text-white truncate">${escapeHtml(f.title)}</h4>
                    ${f.description ? `<p class="text-xs text-slate-500 truncate">${escapeHtml(f.description)}</p>` : ""}
                </div>
                <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                    <label class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
                        <span class="sr-only">Order number</span>
                        <input type="number" min="0" step="1" data-f-order-input="${escapeHtml(f.id)}" value="${orderVal}" class="w-16 min-h-[40px] px-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold tabular-nums text-center">
                        <button type="button" data-f-order-save="${escapeHtml(f.id)}" class="min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-[#0B6E8A] cursor-pointer">Set</button>
                    </label>
                    <button type="button" data-f-move="up" data-f-id="${escapeHtml(f.id)}" ${idx === 0 ? "disabled" : ""} aria-label="Move up" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 disabled:opacity-40 cursor-pointer font-bold">↑</button>
                    <button type="button" data-f-move="down" data-f-id="${escapeHtml(f.id)}" ${idx === folders.length - 1 ? "disabled" : ""} aria-label="Move down" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 disabled:opacity-40 cursor-pointer font-bold">↓</button>
                    <a href="${escapeHtml(previewUrl)}" target="_blank" rel="noopener noreferrer" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 inline-flex items-center">Preview</a>
                    <button type="button" data-f-open="${escapeHtml(f.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-[#0B6E8A] cursor-pointer">Classes</button>
                    <button type="button" data-f-toggle="${escapeHtml(f.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold cursor-pointer ${isPub ? "text-amber-700" : "text-emerald-700"}">${isPub ? "Draft" : "Publish"}</button>
                    <button type="button" data-f-edit="${escapeHtml(f.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 cursor-pointer">Edit</button>
                    <button type="button" data-f-delete="${escapeHtml(f.id)}" class="min-h-[44px] px-3 rounded-xl border border-rose-200 text-xs font-bold text-rose-700 cursor-pointer">Delete</button>
                </div>
            </div>`;
        }).join("");

        foldersListEl.querySelectorAll("[data-f-order-save]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const f = folders.find((it) => it.id === btn.dataset.fOrderSave);
                const input = foldersListEl.querySelector(`[data-f-order-input="${CSS.escape(btn.dataset.fOrderSave)}"]`);
                if (!f || !input) return;
                const nextOrder = Math.max(0, Math.round(Number(input.value) || 0));
                try {
                    await updateDoc(doc(db, DARS_CATEGORIES_COLLECTION, f.id), {
                        order: nextOrder,
                        updatedAt: serverTimestamp()
                    });
                    f.order = nextOrder;
                    f.sortOrderSet = true;
                    folders = sortDarsFolders(folders);
                    clearDarsCache();
                    updateBadgesAndSelects();
                    renderFoldersList();
                    showStatus(`Order for "${f.title}" set to #${nextOrder}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update category order."), "error");
                }
            });
        });

        foldersListEl.querySelectorAll("[data-f-move]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const idx = folders.findIndex((f) => f.id === btn.dataset.fId);
                const dir = btn.dataset.fMove === "up" ? -1 : 1;
                const target = idx + dir;
                if (idx < 0 || target < 0 || target >= folders.length) return;
                const reordered = [...folders];
                const [moved] = reordered.splice(idx, 1);
                reordered.splice(target, 0, moved);
                try {
                    const batch = writeBatch(db);
                    reordered.forEach((f, i) => {
                        batch.update(doc(db, DARS_CATEGORIES_COLLECTION, f.id), { order: i + 1, updatedAt: serverTimestamp() });
                        f.order = i + 1;
                    });
                    await batch.commit();
                    folders = reordered;
                    clearDarsCache();
                    updateBadgesAndSelects();
                    renderFoldersList();
                    showStatus("Category order updated.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to reorder categories."), "error");
                }
            });
        });

        foldersListEl.querySelectorAll("[data-f-open]").forEach((btn) => {
            btn.addEventListener("click", () => {
                activeClassFolderFilter = btn.dataset.fOpen;
                classesFilterSelect.value = activeClassFolderFilter;
                classCategorySelect.value = activeClassFolderFilter;
                bulkCategorySelect.value = activeClassFolderFilter;
                switchSubTab("classes");
                renderClassesList();
            });
        });

        foldersListEl.querySelectorAll("[data-f-toggle]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const f = folders.find((it) => it.id === btn.dataset.fToggle);
                if (!f) return;
                const nextStatus = f.status === "published" ? "draft" : "published";
                try {
                    await updateDoc(doc(db, DARS_CATEGORIES_COLLECTION, f.id), {
                        status: nextStatus,
                        updatedAt: serverTimestamp()
                    });
                    f.status = nextStatus;
                    clearDarsCache();
                    renderFoldersList();
                    showStatus(`Category set to ${nextStatus}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update category status."), "error");
                }
            });
        });

        foldersListEl.querySelectorAll("[data-f-edit]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const f = folders.find((it) => it.id === btn.dataset.fEdit);
                if (!f) return;
                editingFolderId = f.id;
                folderTitleInput.value = f.title;
                folderOrderInput.value = String(Number.isFinite(Number(f.order)) && Number(f.order) > 0 ? Number(f.order) : 1);
                folderSlugInput.value = f.slug || "";
                folderDescInput.value = f.description || "";
                folderCoverInput.value = f.coverUrl || "";
                folderAccentSelect.value = f.accentColor || DARS_ACCENT_PRESETS[0].hex;
                folderStatusSelect.value = f.status === "draft" ? "draft" : "published";
                updateFolderFramePreview();
                folderEditName.textContent = f.title;
                folderEditBanner.classList.remove("hidden");
                folderFormHeading.textContent = "Edit Category";
                folderSaveBtn.textContent = "Update Category";
                folderForm.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        });

        foldersListEl.querySelectorAll("[data-f-delete]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const f = folders.find((it) => it.id === btn.dataset.fDelete);
                if (f) openDeleteFolderModal(f);
            });
        });
    }

    function renderClassesList() {
        const list = activeClassFolderFilter === "ALL"
            ? sortDarsClasses(classes)
            : sortDarsClasses(classes.filter((c) => c.categoryId === activeClassFolderFilter));

        renderSortPreview(
            classesSortPreviewEl,
            list,
            activeClassFolderFilter === "ALL" ? "Sort order" : "Public part order"
        );

        if (list.length === 0) {
            classesListEl.innerHTML = `<div class="p-8 text-center rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500">No classes found in this category yet.</div>`;
            return;
        }

        const folderMap = new Map(folders.map((f) => [f.id, f.title]));

        classesListEl.innerHTML = list.map((c, idx) => {
            const isPub = c.status === "published";
            const catTitle = folderMap.get(c.categoryId) || "Unknown";
            const orderVal = Number.isFinite(Number(c.order)) && Number(c.order) > 0 ? Number(c.order) : (idx + 1);
            const otherFolders = folders.filter((f) => f.id !== c.categoryId);
            return `
            <div class="flex flex-col gap-3 p-4 rounded-2xl bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-white/10">
                <div class="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
                    <div class="min-w-0 flex-1 space-y-1">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[10px] font-bold tabular-nums">Order #${orderVal}</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${isPub ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">${isPub ? "Published" : "Draft"}</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${c.linkType === "youtube" ? "bg-red-100 text-red-700" : (c.linkType === "telegram" ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-700")}">${escapeHtml((c.linkType || "link").toUpperCase())}</span>
                            <span class="text-[11px] font-semibold text-slate-500">${escapeHtml(catTitle)}</span>
                        </div>
                        <h4 class="text-sm font-bold text-[#0F172A] dark:text-white">${escapeHtml(c.title)}</h4>
                        ${c.description ? `<p class="text-xs text-slate-500 truncate">${escapeHtml(c.description)}</p>` : ""}
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                        <label class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
                            <span class="sr-only">Order number</span>
                            <input type="number" min="0" step="1" data-c-order-input="${escapeHtml(c.id)}" value="${orderVal}" class="w-16 min-h-[40px] px-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold tabular-nums text-center">
                            <button type="button" data-c-order-save="${escapeHtml(c.id)}" class="min-h-[40px] px-2.5 rounded-xl border border-slate-200 bg-white text-[11px] font-bold text-[#0B6E8A] cursor-pointer">Set</button>
                        </label>
                        <button type="button" data-c-move="up" data-c-id="${escapeHtml(c.id)}" ${idx === 0 || activeClassFolderFilter === "ALL" ? "disabled" : ""} aria-label="Move up" title="${activeClassFolderFilter === "ALL" ? "Filter by a category to reorder" : "Move up"}" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 disabled:opacity-40 cursor-pointer font-bold">↑</button>
                        <button type="button" data-c-move="down" data-c-id="${escapeHtml(c.id)}" ${idx === list.length - 1 || activeClassFolderFilter === "ALL" ? "disabled" : ""} aria-label="Move down" title="${activeClassFolderFilter === "ALL" ? "Filter by a category to reorder" : "Move down"}" class="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 disabled:opacity-40 cursor-pointer font-bold">↓</button>
                        <button type="button" data-c-toggle="${escapeHtml(c.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold cursor-pointer ${isPub ? "text-amber-700" : "text-emerald-700"}">${isPub ? "Draft" : "Publish"}</button>
                        <button type="button" data-c-edit="${escapeHtml(c.id)}" class="min-h-[44px] px-3 rounded-xl border border-slate-200 text-xs font-bold text-[#0B6E8A] cursor-pointer">Edit</button>
                        <button type="button" data-c-delete="${escapeHtml(c.id)}" class="min-h-[44px] px-3 rounded-xl border border-rose-200 text-xs font-bold text-rose-700 cursor-pointer">Delete</button>
                    </div>
                </div>
                ${otherFolders.length > 0 ? `
                <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-white/10">
                    <label class="text-[11px] font-bold text-slate-500">Move to:</label>
                    <select data-c-move-target="${escapeHtml(c.id)}" class="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold">
                        ${otherFolders.map((of) => `<option value="${escapeHtml(of.id)}">${escapeHtml(of.title)}</option>`).join("")}
                    </select>
                    <button type="button" data-c-move-apply="${escapeHtml(c.id)}" class="min-h-[36px] px-3 rounded-lg bg-slate-800 text-white text-xs font-bold cursor-pointer">Move</button>
                </div>` : ""}
            </div>`;
        }).join("");

        classesListEl.querySelectorAll("[data-c-order-save]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const c = classes.find((it) => it.id === btn.dataset.cOrderSave);
                const input = classesListEl.querySelector(`[data-c-order-input="${CSS.escape(btn.dataset.cOrderSave)}"]`);
                if (!c || !input) return;
                const nextOrder = Math.max(0, Math.round(Number(input.value) || 0));
                try {
                    await updateDoc(doc(db, DARS_CLASSES_COLLECTION, c.id), {
                        order: nextOrder,
                        updatedAt: serverTimestamp()
                    });
                    c.order = nextOrder;
                    c.sortOrderSet = true;
                    classes = sortDarsClasses(classes);
                    clearDarsCache();
                    renderClassesList();
                    showStatus(`Order for "${c.title}" set to #${nextOrder}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update class order."), "error");
                }
            });
        });

        classesListEl.querySelectorAll("[data-c-move]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                if (activeClassFolderFilter === "ALL") return;
                const catList = sortDarsClasses(classes.filter((c) => c.categoryId === activeClassFolderFilter));
                const idx = catList.findIndex((c) => c.id === btn.dataset.cId);
                const dir = btn.dataset.cMove === "up" ? -1 : 1;
                const target = idx + dir;
                if (idx < 0 || target < 0 || target >= catList.length) return;
                const [moved] = catList.splice(idx, 1);
                catList.splice(target, 0, moved);
                try {
                    const batch = writeBatch(db);
                    catList.forEach((c, i) => {
                        batch.update(doc(db, DARS_CLASSES_COLLECTION, c.id), { order: i + 1, updatedAt: serverTimestamp() });
                        c.order = i + 1;
                    });
                    await batch.commit();
                    clearDarsCache();
                    renderClassesList();
                    showStatus("Class order updated.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to reorder classes."), "error");
                }
            });
        });

        classesListEl.querySelectorAll("[data-c-move-apply]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const classId = btn.dataset.cMoveApply;
                const cls = classes.find((c) => c.id === classId);
                const selectEl = classesListEl.querySelector(`[data-c-move-target="${CSS.escape(classId)}"]`);
                const targetCategoryId = selectEl?.value || "";
                if (!cls || !targetCategoryId || targetCategoryId === cls.categoryId) return;
                const oldCatId = cls.categoryId;
                const nextOrder = countClassesForFolder(targetCategoryId) + 1;
                try {
                    await updateDoc(doc(db, DARS_CLASSES_COLLECTION, cls.id), {
                        categoryId: targetCategoryId,
                        order: nextOrder,
                        updatedAt: serverTimestamp()
                    });
                    cls.categoryId = targetCategoryId;
                    cls.order = nextOrder;
                    await Promise.all([syncFolderClassCount(oldCatId), syncFolderClassCount(targetCategoryId)]);
                    clearDarsCache();
                    updateBadgesAndSelects();
                    renderFoldersList();
                    renderClassesList();
                    showStatus("Class moved to the selected category.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to move class."), "error");
                }
            });
        });

        classesListEl.querySelectorAll("[data-c-toggle]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const c = classes.find((it) => it.id === btn.dataset.cToggle);
                if (!c) return;
                const nextStatus = c.status === "published" ? "draft" : "published";
                try {
                    await updateDoc(doc(db, DARS_CLASSES_COLLECTION, c.id), { status: nextStatus, updatedAt: serverTimestamp() });
                    c.status = nextStatus;
                    clearDarsCache();
                    renderClassesList();
                    showStatus(`Class marked as ${nextStatus}.`, "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to update class status."), "error");
                }
            });
        });

        classesListEl.querySelectorAll("[data-c-edit]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const c = classes.find((it) => it.id === btn.dataset.cEdit);
                if (!c) return;
                editingClassId = c.id;
                classCategorySelect.value = c.categoryId;
                classTitleInput.value = c.title;
                classUrlInput.value = c.url;
                classDescInput.value = c.description || "";
                classOrderInput.value = String(c.order || 1);
                classStatusSelect.value = c.status === "draft" ? "draft" : "published";
                classDetectedType.textContent = (c.linkType || "link").toUpperCase();
                classEditName.textContent = c.title;
                classEditBanner.classList.remove("hidden");
                classFormHeading.textContent = "Edit Class";
                classSaveBtn.textContent = "Update Class";
                classForm.scrollIntoView({ behavior: "smooth", block: "start" });
            });
        });

        classesListEl.querySelectorAll("[data-c-delete]").forEach((btn) => {
            btn.addEventListener("click", async () => {
                const c = classes.find((it) => it.id === btn.dataset.cDelete);
                if (!c) return;
                if (!confirm(`Delete class "${c.title}" permanently?`)) return;
                try {
                    await deleteDoc(doc(db, DARS_CLASSES_COLLECTION, c.id));
                    classes = classes.filter((it) => it.id !== c.id);
                    await syncFolderClassCount(c.categoryId);
                    if (editingClassId === c.id) resetClassForm();
                    clearDarsCache();
                    updateBadgesAndSelects();
                    renderFoldersList();
                    renderClassesList();
                    showStatus("Class deleted.", "success");
                } catch (err) {
                    showStatus(getAdminWriteErrorMessage(err, "Failed to delete class."), "error");
                }
            });
        });
    }

    async function loadAll() {
        try {
            const data = await fetchDarsData({ forceRefresh: true, includeHidden: true });
            folders = sortDarsFolders(data.folders || []);
            classes = sortDarsClasses(data.classes || []);
            updateBadgesAndSelects();
            renderFoldersList();
            renderClassesList();
            if (!editingFolderId) {
                folderOrderInput.value = String(folders.length + 1);
            }
            if (!editingClassId) {
                const catCount = classCategorySelect.value ? countClassesForFolder(classCategorySelect.value) : 0;
                classOrderInput.value = String(catCount + 1);
            }
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to load Darses data."), "error");
        }
    }

    folderForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = stripHtmlAndControl(folderTitleInput.value, MAX_MEDIA_TITLE_LEN, "");
        if (!title) {
            showStatus("Category title is required.", "error");
            return;
        }
        const slugRaw = folderSlugInput.value.trim();
        const slug = slugRaw ? buildDarsFolderSlug(slugRaw) : buildDarsFolderSlug(title);
        const description = stripHtmlAndControl(folderDescInput.value, MAX_MEDIA_DESC_LEN, "");
        const rawCover = folderCoverInput.value.trim();
        const coverUrl = rawCover ? sanitizeHttpsUrl(rawCover) : "";
        if (rawCover && !coverUrl) {
            showStatus("Cover image URL must start with https://", "error");
            return;
        }
        const accentColor = sanitizeColor(folderAccentSelect.value, "#0B6E8A");
        const status = folderStatusSelect.value === "draft" ? "draft" : "published";

        const orderVal = Number(folderOrderInput.value);
        const order = Number.isFinite(orderVal) && orderVal >= 0 ? Math.round(orderVal) : folders.length + 1;

        const payload = {
            title,
            slug,
            description,
            coverUrl,
            accentColor,
            status,
            order,
            updatedAt: serverTimestamp()
        };

        folderSaveBtn.disabled = true;
        try {
            if (editingFolderId) {
                await updateDoc(doc(db, DARS_CATEGORIES_COLLECTION, editingFolderId), payload);
                showStatus("Category updated.", "success");
            } else {
                const existingIds = new Set(folders.map((f) => f.id));
                const newId = buildDarsFolderId(title, existingIds);
                payload.classCount = 0;
                payload.createdAt = serverTimestamp();
                await setDoc(doc(db, DARS_CATEGORIES_COLLECTION, newId), payload);
                showStatus("Category created.", "success");
            }
            clearDarsCache();
            resetFolderForm();
            await loadAll();
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to save category."), "error");
        } finally {
            folderSaveBtn.disabled = false;
        }
    });

    classForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const categoryId = classCategorySelect.value;
        if (!categoryId || !folders.some((f) => f.id === categoryId)) {
            showStatus("Create and select a valid category first.", "error");
            return;
        }
        const title = stripHtmlAndControl(classTitleInput.value, MAX_MEDIA_TITLE_LEN, "");
        if (!title) {
            showStatus("Class title is required.", "error");
            return;
        }
        const cleanUrl = sanitizeHttpsUrl(classUrlInput.value.trim());
        if (!cleanUrl) {
            showStatus("Link must be a valid https:// URL.", "error");
            return;
        }
        const dup = classes.find((c) => c.categoryId === categoryId && c.url === cleanUrl && c.id !== editingClassId);
        if (dup) {
            showStatus(`Duplicate link in this category: "${dup.title}" already uses this URL.`, "error");
            return;
        }
        const yt = parseYouTubeUrl(cleanUrl);
        const linkType = detectMediaLinkType(cleanUrl) || "link";
        const description = stripHtmlAndControl(classDescInput.value, MAX_MEDIA_DESC_LEN, "");
        const status = classStatusSelect.value === "draft" ? "draft" : "published";
        const orderVal = Number(classOrderInput.value);
        const order = Number.isFinite(orderVal) && orderVal >= 0 ? Math.round(orderVal) : countClassesForFolder(categoryId) + 1;

        const payload = {
            categoryId,
            title,
            description,
            url: yt.valid ? yt.canonicalUrl : cleanUrl,
            linkType,
            videoId: yt.valid ? (yt.videoId || "") : "",
            playlistId: yt.valid ? (yt.playlistId || "") : "",
            status,
            order,
            updatedAt: serverTimestamp()
        };

        classSaveBtn.disabled = true;
        try {
            let oldCatId = "";
            if (editingClassId) {
                const prev = classes.find((c) => c.id === editingClassId);
                oldCatId = prev?.categoryId || "";
                await updateDoc(doc(db, DARS_CLASSES_COLLECTION, editingClassId), payload);
                showStatus("Class updated.", "success");
            } else {
                payload.createdAt = serverTimestamp();
                await addDoc(collection(db, DARS_CLASSES_COLLECTION), payload);
                showStatus("Class added.", "success");
            }
            clearDarsCache();
            resetClassForm();
            await loadAll();
            await syncFolderClassCount(categoryId);
            if (oldCatId && oldCatId !== categoryId) await syncFolderClassCount(oldCatId);
        } catch (err) {
            showStatus(getAdminWriteErrorMessage(err, "Failed to save class."), "error");
        } finally {
            classSaveBtn.disabled = false;
        }
    });

    bulkBtn.addEventListener("click", async () => {
        const categoryId = bulkCategorySelect.value;
        if (!categoryId || !folders.some((f) => f.id === categoryId)) {
            showStatus("Select a target category first.", "error");
            return;
        }
        const entries = parseBulkMediaLines(bulkArea.value);
        if (entries.length === 0) {
            showStatus("Paste at least one link.", "error");
            return;
        }
        bulkBtn.disabled = true;
        bulkBtn.textContent = "Importing...";
        const targetStatus = bulkStatusSelect.value === "draft" ? "draft" : "published";
        const report = [];
        let nextOrder = countClassesForFolder(categoryId) + 1;
        let successCount = 0;

        for (const entry of entries) {
            const cleanUrl = sanitizeHttpsUrl(entry.url);
            if (!cleanUrl) {
                report.push({ ok: false, text: `Line ${entry.lineNumber}: Invalid URL (https:// required)` });
                continue;
            }
            const yt = parseYouTubeUrl(cleanUrl);
            const canonicalUrl = yt.valid ? yt.canonicalUrl : cleanUrl;
            const dup = classes.find((c) => c.categoryId === categoryId && (c.url === canonicalUrl || c.url === cleanUrl));
            if (dup) {
                report.push({ ok: false, text: `Line ${entry.lineNumber}: Skipped duplicate ("${dup.title}")` });
                continue;
            }
            const linkType = detectMediaLinkType(canonicalUrl) || "link";
            const safeTitle = stripHtmlAndControl(entry.title || `Class ${nextOrder}`, MAX_MEDIA_TITLE_LEN, `Class ${nextOrder}`);
            try {
                const payload = {
                    categoryId,
                    title: safeTitle,
                    description: "",
                    url: canonicalUrl,
                    linkType,
                    videoId: yt.valid ? (yt.videoId || "") : "",
                    playlistId: yt.valid ? (yt.playlistId || "") : "",
                    status: targetStatus,
                    order: nextOrder,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                };
                const ref = await addDoc(collection(db, DARS_CLASSES_COLLECTION), payload);
                classes.push({ id: ref.id, ...payload });
                nextOrder += 1;
                successCount += 1;
                report.push({ ok: true, text: `Line ${entry.lineNumber}: Added "${safeTitle}" (${linkType})` });
            } catch (err) {
                report.push({ ok: false, text: `Line ${entry.lineNumber}: ${getAdminWriteErrorMessage(err, "Save failed")}` });
            }
        }

        await syncFolderClassCount(categoryId);
        clearDarsCache();
        bulkReport.classList.remove("hidden");
        bulkReport.innerHTML = report.map(r => `<div class="${r.ok ? "text-emerald-700" : "text-rose-700"} font-medium">${escapeHtml(r.text)}</div>`).join("");
        if (successCount > 0) bulkArea.value = "";
        showStatus(`Imported ${successCount} of ${entries.length} classes.`, successCount > 0 ? "success" : "error");
        bulkBtn.disabled = false;
        bulkBtn.textContent = "Import Classes";
        await loadAll();
    });

    folderTitleInput.addEventListener("input", updateFolderFramePreview);
    folderCoverInput.addEventListener("input", updateFolderFramePreview);
    folderAccentSelect.addEventListener("change", updateFolderFramePreview);
    root.querySelector("#dars-folder-cancel-edit").addEventListener("click", resetFolderForm);
    root.querySelector("#dars-folder-reset-btn").addEventListener("click", resetFolderForm);
    root.querySelector("#dars-class-cancel-edit").addEventListener("click", resetClassForm);
    root.querySelector("#dars-class-reset-btn").addEventListener("click", resetClassForm);
    classesFilterSelect.addEventListener("change", () => {
        activeClassFolderFilter = classesFilterSelect.value;
        renderClassesList();
    });

    updateFolderFramePreview();
    await loadAll();
}
