import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { resolveBookAccessState, isPremiumBook } from "../js/book-notice.js";
import { normalizeArticleDoc, validateAndSanitizeArticleForSave } from "../schema-validator.js";

const rootDir = process.cwd();

function readUtf8(relPath) {
    return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

test("1. resolveBookAccessState treats Free, unpriced, and legacy bare-category books as Free", () => {
    // Explicit free flags always win even if price or category look legacy
    const explicitFree = resolveBookAccessState({
        title: "Free History Book",
        type: "BOOK",
        isBook: true,
        isPaid: false,
        isPremium: false,
        price: 0,
        category: "Premium Book"
    });
    assert.deepStrictEqual(explicitFree, {
        isPremium: false,
        isPaid: false,
        isFree: true,
        price: 0,
        accessType: "free"
    });
    assert.strictEqual(isPremiumBook(explicitFree), false);

    // Missing/undefined paid flags and Books category never force Premium
    const missingFlags = resolveBookAccessState({
        title: "Unset Book",
        type: "BOOK",
        category: "Books"
    });
    assert.strictEqual(missingFlags.isPremium, false);
    assert.strictEqual(missingFlags.isPaid, false);
    assert.strictEqual(missingFlags.price, 0);

    // Legacy bare "Premium Book" category without price or explicit paid/premium flag normalizes to Free
    const legacyBareCat = resolveBookAccessState({
        title: "Legacy Free Book",
        category: "Premium Book"
    });
    assert.strictEqual(legacyBareCat.isPremium, false);
    assert.strictEqual(legacyBareCat.isPaid, false);
    assert.strictEqual(legacyBareCat.price, 0);

    // Explicit price === 0 without explicit premium flag is Free
    const zeroPrice = resolveBookAccessState({
        category: "Premium Book",
        price: "0"
    });
    assert.strictEqual(zeroPrice.isPremium, false);
    assert.strictEqual(zeroPrice.price, 0);

    // Explicit type: "free" / accessType: "free" is Free
    assert.strictEqual(resolveBookAccessState({ type: "free" }).isPremium, false);
    assert.strictEqual(resolveBookAccessState({ bookType: "free", price: 49 }).isPremium, false);
    assert.strictEqual(resolveBookAccessState({ accessType: "free", price: 49 }).isPremium, false);

    // Explicit Paid / Premium books remain Premium with resolved price
    const paidBook = resolveBookAccessState({
        title: "Paid Book",
        type: "BOOK",
        isBook: true,
        isPaid: true,
        isPremium: true,
        price: 49
    });
    assert.deepStrictEqual(paidBook, {
        isPremium: true,
        isPaid: true,
        isFree: false,
        price: 49,
        accessType: "premium"
    });
    assert.strictEqual(isPremiumBook({ price: "79" }), true);
    assert.strictEqual(isPremiumBook({ isPaid: true }), true);
    assert.strictEqual(isPremiumBook({ bookType: "premium" }), true);
});

test("2. schema-validator persists explicit isPaid/isPremium/price=0 for Free books and normalizes legacy docs", () => {
    const savedFree = validateAndSanitizeArticleForSave({
        title: "Khilafathurrashida",
        content: "Historical volume",
        type: "BOOK",
        isBook: true,
        category: "Books",
        isPaid: false,
        isPremium: false,
        price: 0,
        tags: ["History", "premium", "paid"]
    });
    assert.strictEqual(savedFree.isBook, true);
    assert.strictEqual(savedFree.isPaid, false);
    assert.strictEqual(savedFree.isPremium, false);
    assert.strictEqual(savedFree.price, 0);
    assert.strictEqual(savedFree.bookType, "free");
    assert.strictEqual(savedFree.accessType, "free");
    assert.deepStrictEqual(savedFree.tags, ["History"]);

    const savedPaid = validateAndSanitizeArticleForSave({
        title: "Premium Study",
        content: "Paid edition",
        type: "BOOK",
        isBook: true,
        isPaid: true,
        isPremium: true,
        price: "49"
    });
    assert.strictEqual(savedPaid.isPaid, true);
    assert.strictEqual(savedPaid.isPremium, true);
    assert.strictEqual(savedPaid.price, 49);
    assert.strictEqual(savedPaid.bookType, "premium");
    assert.strictEqual(savedPaid.accessType, "premium");

    // Legacy document with category "Books" or bare "Premium Book" & price: 0 stays Free
    const normalizedLegacy = normalizeArticleDoc({
        title: "Legacy Khilafath",
        category: "Books",
        type: "BOOK",
        isBook: true
    }, "legacy_free_1");
    assert.strictEqual(normalizedLegacy.isPremium, false);
    assert.strictEqual(normalizedLegacy.isPaid, false);
    assert.strictEqual(normalizedLegacy.price, 0);

    const normalizedZeroPrice = normalizeArticleDoc({
        title: "Zero Price Legacy",
        category: "Premium Book",
        type: "BOOK",
        isBook: true,
        price: 0
    }, "legacy_free_2");
    assert.strictEqual(normalizedZeroPrice.isPremium, false);
    assert.strictEqual(normalizedZeroPrice.isPaid, false);
    assert.strictEqual(normalizedZeroPrice.price, 0);
});

test("3. Admin, Feeds, Book Reader, and Paywall use resolveBookAccessState and Free-safe defaults", () => {
    const adminJs = readUtf8("admin.js");
    const appJs = readUtf8("app.js");
    const articleHtml = readUtf8("article.html");
    const bookDataJs = readUtf8("js/book-data.js");
    const paywallJs = readUtf8("js/paywall-service.js");
    const homeFeedJs = readUtf8("api/home-feed.js");
    const imageLoaderJs = readUtf8("js/public-image-loader.js");

    assert.ok(adminJs.includes("resolveBookAccessState"), "admin.js imports/uses resolveBookAccessState");
    assert.ok(adminJs.includes("isPaid: isPaid") && adminJs.includes("isPaid: isPrem"), "admin.js explicitly writes isPaid alongside isPremium");
    assert.ok(adminJs.includes('if (!isPremium && (tagId === "premium-book"'), "admin.js cleans legacy premium-book category when saving Free");
    assert.ok(adminJs.includes('priceInput.value = "0"') || adminJs.includes('priceInput.value = String('), "admin.js resets/syncs price input cleanly");

    assert.ok(appJs.includes("resolveBookAccessState"), "app.js uses resolveBookAccessState");
    assert.ok(appJs.includes('"__FREE__"') && appJs.includes('"__PREMIUM__') && appJs.includes("Read Free"), "app.js preserves All / Free / Premium filter options and unlocked Read Free CTA");

    assert.ok(articleHtml.includes("resolveBookAccessState"), "article.html uses resolveBookAccessState");
    assert.ok(articleHtml.includes('"isPaid"'), "article.html projects isPaid");

    assert.ok(bookDataJs.includes("resolveBookAccessState") && bookDataJs.includes('"isPaid"'), "book-data.js projects isPaid and uses resolveBookAccessState");
    assert.ok(paywallJs.includes("resolveBookAccessState"), "paywall-service.js checks resolveBookAccessState before prompting payment");
    assert.ok(homeFeedJs.includes('"isPaid"'), "api/home-feed.js projects isPaid");
    assert.ok(imageLoaderJs.includes('"isPaid"'), "js/public-image-loader.js projects isPaid");
});

test("4. Header profile/account avatar button has symmetric circular sizing, spacing, and center crop", () => {
    const indexHtml = readUtf8("index.html");
    const articleHtml = readUtf8("article.html");
    const stylesCss = readUtf8("styles.css");

    // #header-user-btn & #header-signin-btn in index.html must not have .wuas-icon-btn (44px min-height)
    const indexUserBtnMatch = indexHtml.match(/<button id="header-user-btn"[^>]*>/);
    const indexSigninBtnMatch = indexHtml.match(/<button id="header-signin-btn"[^>]*>/);
    assert.ok(indexUserBtnMatch && !indexUserBtnMatch[0].includes("wuas-icon-btn"), "#header-user-btn does not inherit wuas-icon-btn min-height");
    assert.ok(indexSigninBtnMatch && !indexSigninBtnMatch[0].includes("wuas-icon-btn"), "#header-signin-btn does not inherit wuas-icon-btn min-height");

    // Avatar images in both headers use object-cover object-center
    assert.ok(indexHtml.includes('id="header-user-avatar-img" class="w-full h-full object-cover object-center'), "index.html avatar uses object-cover object-center");
    assert.ok(articleHtml.includes('id="header-user-avatar-img" class="w-full h-full object-cover object-center'), "article.html avatar uses object-cover object-center");

    // CSS enforces 1:1 square dimensions, spacing from search button, and edge breathing room
    assert.ok(stylesCss.includes("aspect-ratio: 1 / 1;"), "styles.css sets aspect-ratio: 1 / 1 on header avatar button");
    assert.ok(stylesCss.includes("object-position: center center;"), "styles.css centers header avatar crop");
    assert.ok(stylesCss.includes(".wuas-header .nav-actions") && stylesCss.includes("gap: 8px;"), "styles.css keeps clean 8px gap between search and profile icon");
    assert.ok(stylesCss.includes("padding-inline: 10px 14px;"), "styles.css keeps right-edge breathing room in header");
});

test("5. Zero regressions on serverless function count (<= 12) and consolidated WhatsApp API", () => {
    const apiFiles = fs.readdirSync(path.join(rootDir, "api")).filter((f) => f.endsWith(".js"));
    assert.ok(apiFiles.length <= 12, `Expected <= 12 serverless functions, found ${apiFiles.length}`);
    assert.ok(apiFiles.includes("whatsapp.js"), "Consolidated api/whatsapp.js exists");
});
