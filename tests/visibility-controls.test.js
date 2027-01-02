import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    CONTENT_STATUSES,
    normalizeContentStatus,
    isDraftStatus,
    isAdminOnlyStatus,
    getStatusMeta,
    isPubliclyPublished,
    canViewerAccessRecord,
    filterPublicCollections
} from "../js/public-status.js";
import { validateAndSanitizeArticleForSave, normalizeArticleDoc } from "../schema-validator.js";

let passed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`  ✓ ${name}`);
    } catch (err) {
        console.error(`  ✗ ${name}:`, err.message);
        process.exitCode = 1;
    }
}

const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");
const adminVideosJs = fs.readFileSync(path.resolve("admin-videos.js"), "utf8");
const adminDarsesJs = fs.readFileSync(path.resolve("admin-darses.js"), "utf8");
const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");
const bookDataJs = fs.readFileSync(path.resolve("js/book-data.js"), "utf8");
const firestoreRules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
const blueprintJson = fs.readFileSync(path.resolve("firebase-blueprint.json"), "utf8");
const apiImageJs = fs.readFileSync(path.resolve("api/image.js"), "utf8");
const apiOgJs = fs.readFileSync(path.resolve("api/og.js"), "utf8");
const stylesCss = fs.readFileSync(path.resolve("styles.css"), "utf8");

console.log("Running WUAS publication visibility & security verification checks...");

test("1. Status normalization & helpers handle draft, admins_only, public/published, and approved", () => {
    assert.equal(normalizeContentStatus("draft"), CONTENT_STATUSES.DRAFT);
    assert.equal(normalizeContentStatus("admins_only"), CONTENT_STATUSES.ADMINS_ONLY);
    assert.equal(normalizeContentStatus("ADMINS_ONLY"), CONTENT_STATUSES.ADMINS_ONLY);
    assert.equal(normalizeContentStatus("public"), CONTENT_STATUSES.PUBLISHED);
    assert.equal(normalizeContentStatus("published"), CONTENT_STATUSES.PUBLISHED);
    assert.equal(normalizeContentStatus("approved"), "approved");
    assert.equal(normalizeContentStatus("", false), CONTENT_STATUSES.DRAFT);

    assert.equal(isDraftStatus({ status: "draft" }), true);
    assert.equal(isDraftStatus({ status: "admins_only" }), false);
    assert.equal(isAdminOnlyStatus({ status: "admins_only" }), true);
    assert.equal(isAdminOnlyStatus({ status: "published" }), false);

    assert.equal(getStatusMeta("draft").label, "Draft");
    assert.equal(getStatusMeta("admins_only").label, "Admins Only");
    assert.equal(getStatusMeta("published").label, "Public");
});

test("2. Public vs Admin visibility access control enforces draft & admins_only isolation (including parent books)", () => {
    const publicBook = { id: "book-pub", title: "Live Book", type: "BOOK", isBook: true, status: "published" };
    const adminBook = { id: "book-adm", title: "Staff Book", type: "BOOK", isBook: true, status: "admins_only" };
    const draftBook = { id: "book-drf", title: "Draft Book", type: "BOOK", isBook: true, status: "draft" };

    const pubChapter = { id: "ch-1", title: "Live Ch", isChapter: true, bookId: "book-pub", status: "published" };
    const adminChapter = { id: "ch-2", title: "Admin Ch", isChapter: true, bookId: "book-pub", status: "admins_only" };
    const draftChapter = { id: "ch-3", title: "Draft Ch", isChapter: true, bookId: "book-pub", status: "draft" };
    const pubChapterInAdminBook = { id: "ch-4", title: "Ch in Admin Book", isChapter: true, bookId: "book-adm", status: "published" };

    // Non-admin public visitors
    assert.equal(isPubliclyPublished(publicBook), true);
    assert.equal(isPubliclyPublished(adminBook), false);
    assert.equal(isPubliclyPublished(draftBook), false);
    assert.equal(canViewerAccessRecord(pubChapter, false, publicBook), true);
    assert.equal(canViewerAccessRecord(adminChapter, false, publicBook), false);
    assert.equal(canViewerAccessRecord(draftChapter, false, publicBook), false);
    assert.equal(canViewerAccessRecord(pubChapterInAdminBook, false, adminBook), false);

    // Authenticated admins
    assert.equal(canViewerAccessRecord(adminBook, true), true);
    assert.equal(canViewerAccessRecord(draftBook, true), true);
    assert.equal(canViewerAccessRecord(adminChapter, true, publicBook), true);
    assert.equal(canViewerAccessRecord(draftChapter, true, publicBook), true);
    assert.equal(canViewerAccessRecord(pubChapterInAdminBook, true, adminBook), true);

    const filtered = filterPublicCollections(
        [
            { id: "art-pub", title: "Public Article", status: "published" },
            { id: "art-adm", title: "Admin Article", status: "admins_only" },
            { id: "art-drf", title: "Draft Article", status: "draft" },
            pubChapter,
            adminChapter,
            draftChapter,
            pubChapterInAdminBook
        ],
        [publicBook, adminBook, draftBook]
    );
    assert.deepEqual(filtered.books.map(b => b.id), ["book-pub"]);
    assert.deepEqual(filtered.articles.map(a => a.id), ["art-pub", "ch-1"]);
});

test("3. Schema validator & doc normalizer support admins_only and draft bodyless saves", () => {
    const adminSave = validateAndSanitizeArticleForSave({
        title: "Admins Review Piece",
        author: "Staff",
        category: "articles",
        content: "<p>Internal staff review content here.</p>",
        status: "admins_only"
    });
    assert.equal(adminSave.status, "admins_only");

    const draftNoBody = validateAndSanitizeArticleForSave({
        title: "Draft Headline Only",
        author: "Author",
        category: "articles",
        content: "",
        status: "draft"
    });
    assert.equal(draftNoBody.status, "draft");

    const publicAlias = validateAndSanitizeArticleForSave({
        title: "Public Article",
        author: "Author",
        category: "articles",
        content: "Published story body content.",
        status: "public"
    });
    assert.equal(publicAlias.status, "published");

    const normalized = normalizeArticleDoc({ title: "A", status: "ADMINS_ONLY" }, "doc-1");
    assert.equal(normalized.status, "admins_only");
});

test("4. Admin UI & JS expose Draft, Publish for Admins, Publish for Public, filters, and quick-switch controls", () => {
    assert.match(adminHtml, /name="content-status" value="published"/);
    assert.match(adminHtml, /name="content-status" value="admins_only"/);
    assert.match(adminHtml, /name="content-status" value="draft"/);
    assert.match(adminHtml, /id="save-book-draft-btn"[^>]*data-status="draft"/);
    assert.match(adminHtml, /id="publish-book-admins-btn"[^>]*data-status="admins_only"/);
    assert.match(adminHtml, /id="publish-book-cover-btn"[^>]*data-status="published"/);
    assert.match(adminHtml, /id="bm-save-chapter-draft-btn"[^>]*data-status="draft"/);
    assert.match(adminHtml, /id="bm-publish-chapter-admins-btn"[^>]*data-status="admins_only"/);
    assert.match(adminHtml, /id="bm-publish-article-btn"[^>]*data-status="published"/);
    assert.match(adminHtml, /id="book-status-adminsonly-count"/);
    assert.match(adminHtml, /id="article-status-adminsonly-count"/);

    assert.match(adminJs, /async function updateContentVisibilityStatus/);
    assert.match(adminJs, /data-action="quick-change-status"/);
    assert.match(adminJs, /syncBookChapterReferences/);
    assert.match(stylesCss, /\.admin-status-badge--admins/);
    assert.match(stylesCss, /\.wuas-preview-banner--admins/);
});

test("5. Videos and Darses modules remain untouched by Book/Article visibility controls", () => {
    assert.doesNotMatch(adminVideosJs, /admins_only/);
    assert.doesNotMatch(adminDarsesJs, /admins_only/);
});

test("6. Reader & book-data enforce visibility, pass authToken for verified admins, and isolate caches", () => {
    assert.match(bookDataJs, /canViewerAccessRecord/);
    assert.match(bookDataJs, /options\.includeRestricted/);
    assert.match(bookDataJs, /options\.authToken/);
    assert.match(bookDataJs, /if \(!isPubliclyPublished\(book\)\) return null;/);

    assert.match(articleHtml, /async function resolveReaderAdminSession/);
    assert.match(articleHtml, /function buildAdminVisibilityBannerHtml/);
    assert.match(articleHtml, /async function resolveReaderParentBook/);
    assert.match(articleHtml, /canViewerAccessRecord\(/);
    assert.match(articleHtml, /reader-admin-preview-banner/);
});

const appJs = fs.readFileSync(path.resolve("app.js"), "utf8");
const publicImageLoaderJs = fs.readFileSync(path.resolve("js/public-image-loader.js"), "utf8");
const authSystemJs = fs.readFileSync(path.resolve("js/auth-system.js"), "utf8");
const serverFirebaseJs = fs.readFileSync(path.resolve("js/server-firebase.js"), "utf8");
const apiHomeFeedJs = fs.readFileSync(path.resolve("api/home-feed.js"), "utf8");

test("7. Firestore rules, blueprint, image/og endpoints enforce admins_only & draft security + admin role check", () => {
    assert.match(firestoreRules, /function isPublished\(\)[\s\S]*resource\.data\.get\('status', ''\) in \['published', 'approved', 'public'\]/);
    assert.match(firestoreRules, /function isValidArticleStatus\(data\)[\s\S]*'admins_only'/);
    assert.match(firestoreRules, /get\(\/databases\/\$\(database\)\/documents\/users\/\$\(request\.auth\.uid\)\)\.data\.role == 'admin'/);
    assert.match(JSON.parse(blueprintJson).entities.Article.properties.status.enum.join(","), /admins_only/);
    assert.match(JSON.parse(blueprintJson).entities.Article.properties.status.enum.join(","), /public/);
    assert.match(apiImageJs, /isParentBookUnpublished/);
    assert.match(apiOgJs, /isParentBookNonPublic/);
    assert.match(apiHomeFeedJs, /"public"/);
});

test("8. Auth & server admin verification consistently support email allowlist and users/{uid}.role == admin", () => {
    assert.match(authSystemJs, /export async function waitForInitialAuthState/);
    assert.match(authSystemJs, /export async function getCurrentAuthSession/);
    assert.match(serverFirebaseJs, /async function hasFirestoreAdminRole/);
    assert.match(serverFirebaseJs, /tryGetAuthenticatedAdmin/);
});

test("9. public-image-loader & book-data isolate 403/permission-denied errors and never issue unauthenticated unfiltered queries", () => {
    assert.match(publicImageLoaderJs, /if \(!isTestRunner && includeRestricted && cleanToken\)/);
    assert.match(publicImageLoaderJs, /err\.isPermissionDenied = true/);
    assert.match(publicImageLoaderJs, /cacheKey = `firestore:collection:\$\{collectionName\}:\$\{includeRestricted \? "admin" : "pub"\}`/);
    assert.match(publicImageLoaderJs, /if \(!includeRestricted && payload\.hasFirestoreContent\)/);
    assert.match(publicImageLoaderJs, /Promise\.allSettled\(\[/);

    assert.match(bookDataJs, /let sawForbiddenBook = false/);
    assert.match(bookDataJs, /notFoundErr\.isRestricted = true/);
    assert.match(bookDataJs, /err\.isPermissionDenied = true/);
});

test("10. Home (app.js) waits for auth resolution, renders admin badges, isolates Updates from Videos/Darses, and blocks restricted update leaks", () => {
    assert.match(appJs, /await waitForInitialAuthState\(2200\)/);
    assert.match(appJs, /includeRestricted:\s*true,\s*authToken:\s*authSession\.idToken,\s*forceRefresh:\s*true/);
    assert.match(appJs, /function buildAdminStatusBadgeHtml\(/);
    assert.match(appJs, /window\.addEventListener\("nuqtha_auth_changed"/);
    assert.match(appJs, /canViewerAccessRecord\(item,\s*isAdminViewer,\s*parentBook\)/);
    assert.match(appJs, /const realToCache = allArticles\.filter\(item => !item\._isFallback && !isExcludedPublicRecord\(item\) && isPubliclyPublished\(item\)\)/);
    assert.match(appJs, /safeCacheArticles\(realToCache,/);
    assert.match(appJs, /hydrateAdminUpdateItem[\s\S]*appDataPromiseSettled/);
});

test("11. Reader (article.html) resolves Firestore admin role, avoids unfiltered anon queries, shows restricted fallback card, and reloads on auth change", () => {
    assert.match(articleHtml, /async function hasFirestoreAdminRoleForUser/);
    assert.match(articleHtml, /await waitForInitialAuthState\(2200\)/);
    assert.match(articleHtml, /lightweight_articles_admin/);
    assert.match(articleHtml, /id="reader-restricted-card"/);
    assert.match(articleHtml, /window\.addEventListener\("nuqtha_auth_changed"/);
    assert.doesNotMatch(articleHtml, /Fallback: also match by slug without status filter/);
});

test("12. Vercel Hobby Serverless Function count stays <= 12", () => {
    const walkJs = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        return entries.flatMap(entry => {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) return walkJs(full);
            return entry.name.endsWith(".js") ? [full] : [];
        });
    };
    const apiFiles = walkJs(path.resolve("api"));
    assert.ok(apiFiles.length <= 12, `Expected <= 12 serverless functions under api/, found ${apiFiles.length}`);
});

console.log(`\nTotal passed: ${passed}`);

