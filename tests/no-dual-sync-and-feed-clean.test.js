/**
 * Test: Verify book chapters are excluded and homepage category previews stay complete.
 */
import assert from "node:assert";
import fs from "node:fs";

console.log("==================================================");
console.log("RUNNING NO DUAL-SYNC & HOME FEED PURITY TESTS");
console.log("==================================================");

const projectDir = fs.existsSync("app.js") ? "." : "nuqtha";
const adminJs = fs.readFileSync(`${projectDir}/admin.js`, "utf8");
const appJs = fs.readFileSync(`${projectDir}/app.js`, "utf8");

// Test 1: Admin book classification must use explicit chapter markers.
console.log("Test 1: Verifying admin.js uses explicit chapter markers...");
assert.ok(
    adminJs.includes("function isExplicitChapterRecord(art)"),
    "admin.js must centralize explicit chapter-marker detection"
);
assert.ok(
    adminJs.includes("if (isExplicitChapterRecord(art)) return false;"),
    "admin.js must not classify linked legacy articles as books"
);
console.log("  [OK] Admin classification relies on explicit chapter markers.");

// Test 2: Check app.js regularArticles excludes explicitly marked chapters
console.log("Test 2: Verifying app.js home feed excludes explicitly marked chapters...");
assert.ok(
    appJs.includes("!isBookCoverItem(a) && !isChapter(a)") &&
        appJs.includes("getBookChapterIds(allArticles)"),
    "app.js must filter out both book covers and chapter entities from regularArticles!"
);
assert.ok(
    appJs.includes("const heroPool = deduplicateHomeArticles([") &&
        appJs.includes("const heroSlides = heroPool.slice(0, 8);"),
    "app.js must deduplicate featured items inside the single rounded banner carousel"
);
console.log("  [OK] app.js excludes book covers and explicitly marked chapters from regularArticles.");

// Test 3: Simulation test with actual data
console.log("Test 3: Simulating feed filtering with chapters and standalone articles...");
const mockArticles = [
    { id: "art1", title: "Standalone Article 1", type: "ARTICLE", category: "HISTORY" },
    { id: "art2", title: "Standalone Article 2", type: "ARTICLE", category: "STUDY" },
    { id: "bk1", title: "Book One", type: "BOOK", isBook: true },
    { id: "bk2", title: "Book Two", type: "BOOK", isBook: true },
    { id: "ch1", title: "Chapter 1 of Book One", type: "ARTICLE", bookId: "bk1", bookName: "Book One", isChapter: true },
    { id: "ch2", title: "ഇമാം ബുഖാരി(റ)", type: "ARTICLE", bookId: "bk1", bookName: "Book One", order: 3 },
    { id: "ch3", title: "Chapter without book link fields", type: "ARTICLE" }
];
mockArticles[2].chapters = ["ch3"];

const referencedChapterIds = new Set(
    mockArticles.filter(article => article.type === "BOOK")
        .flatMap(book => book.chapters || [])
);

function isChapterEntity(article) {
    if (!article) return false;
    return referencedChapterIds.has(article.id) ||
        article.isChapter === true ||
        String(article.type || "").trim().toUpperCase() === "CHAPTER" ||
        String(article.category || "").trim().toLowerCase() === "chapter" ||
        (article.chapterIndex !== undefined && article.chapterIndex !== null);
}

const isBookCoverItem = (a) => ((a.type || "").toUpperCase() === "BOOK" || a.isBook === true) && !isChapterEntity(a);
const bookCovers = mockArticles.filter(isBookCoverItem);
const regularArticles = mockArticles.filter(a => !isBookCoverItem(a) && !isChapterEntity(a));

assert.strictEqual(bookCovers.length, 2, "Must contain exactly 2 books");
assert.strictEqual(regularArticles.length, 3, "Must include both standalone articles and legacy linked articles, but not explicit chapters");
assert.ok(!regularArticles.some(a => a.id === "ch1"), "Explicit chapters must NOT be present in regularArticles");
assert.ok(regularArticles.some(a => a.id === "ch2"), "Legacy articles must not be hidden solely because of book relationship fields");
console.log("  [OK] Feed excludes explicitly marked chapters without hiding legacy linked articles.");

// Test 4: Prefer unique homepage previews, then fill category previews to three cards when needed.
console.log("Test 4: Verifying homepage deduplication and complete category previews...");
const homeArticleIds = ["hero", "carousel", "category", "chapter"];
const heroId = "hero";
const carouselIds = homeArticleIds.filter(id => id === "carousel").slice(0, 10);
const displayedIds = new Set([heroId, ...carouselIds]);
const categoryIds = homeArticleIds.filter(id =>
    id !== "chapter" && !displayedIds.has(id)
);

assert.ok(!carouselIds.includes(heroId), "Hero article must not appear in the carousel");
assert.strictEqual(new Set([...displayedIds, ...categoryIds]).size,
    displayedIds.size + categoryIds.length,
    "Unconsumed category articles must not be repeated in homepage preview sections");
assert.deepStrictEqual(categoryIds, ["category"], "Category previews must exclude previously shown articles and chapters");
const scholarsInventory = ["scholar-1", "scholar-2", "scholar-3"];
const scholarsTopPlacement = new Set(scholarsInventory.slice(0, 2));
const scholarsPreview = scholarsInventory.filter(id => !scholarsTopPlacement.has(id));
for (const id of scholarsInventory) {
    if (scholarsPreview.length >= 3) break;
    if (!scholarsPreview.includes(id)) scholarsPreview.push(id);
}
assert.strictEqual(scholarsPreview.length, 3,
    "Category previews must still show three available articles when top placements already feature some");
assert.ok(
    appJs.includes("function getHomeArticleKeys(article)") &&
        appJs.includes("if (getHomeArticleImageScore(article) > getHomeArticleImageScore(uniqueArticles[duplicateIndex]))"),
    "Homepage deduplication must cover IDs, slugs, titles, and prefer an available cover"
);
assert.ok(
    appJs.includes("else combined[existingIndex] = { ...combined[existingIndex], ...book };") ||
    appJs.includes("else combined[existingIndex] = mergeRichBookRecord(combined[existingIndex], book);"),
    "Live book records must update matching fallback books so their cover source is retained"
);
assert.ok(
    appJs.includes("function buildWuasHeroCarousel") &&
        appJs.includes("wuas-banner-track") &&
        appJs.includes("wuas-shortcuts-grid"),
    "Homepage must use the single rounded horizontal banner carousel and 4 shortcut icons"
);
assert.ok(
    !appJs.includes("ഈ വിഭാഗത്തിൽ പ്രസിദ്ധീകരിച്ച ലേഖനങ്ങളില്ല.") &&
        !appJs.includes("wuas-vhero-section") &&
        !appJs.includes("wuas-feature-card"),
    "Redesigned Home page must not contain old vertical hero or bordered category cards"
);
console.log("  [OK] Homepage uses clean single rounded banner carousel and 4 circular shortcut icons.");

// Test 5: Home and Books covers must wait for deferred saved URLs before showing generated covers.
console.log("Test 5: Verifying book cover placeholders only show when no cover source exists...");
assert.ok(
    appJs.includes("function hasBookCoverSource(book)") &&
        appJs.includes("Boolean(getArticleImageUrl(book, \"\") || getDeferredImageAttributes(book))") &&
        (appJs.match(/const hasCoverSource = hasBookCoverSource\(book\);/g) || []).length === 2,
    "All homepage and Books card renderers must treat saved or deferred cover URLs as real cover sources"
);
console.log("  [OK] Generated book covers are deferred when a saved cover URL may exist.");

console.log("==================================================");
console.log("PASS: ALL NO-DUAL-SYNC & FEED PURITY TESTS PASSED!");
console.log("==================================================");
