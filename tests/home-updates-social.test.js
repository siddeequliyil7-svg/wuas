import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    formatUpdateDate,
    normalizeHomeUpdateItem,
    normalizeHomeUpdatesDoc,
    normalizeSocialLinksDoc,
    normalizeSocialUrl,
    normalizeWhatsAppLink,
    sanitizeUpdateLink
} from "../js/home-settings-store.js";

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`✓ ${name}`);
}

test("normalizeWhatsAppLink converts phone numbers to wa.me links", () => {
    assert.equal(normalizeWhatsAppLink("+91 98765 43210"), "https://wa.me/919876543210");
    assert.equal(normalizeWhatsAppLink("9876543210"), "https://wa.me/9876543210");
    assert.equal(normalizeWhatsAppLink("0091-9876-543210"), "https://wa.me/00919876543210");
    assert.equal(normalizeWhatsAppLink("12345"), "");
});

test("normalizeWhatsAppLink allows https channel/group URLs and rejects unsafe schemes", () => {
    assert.equal(
        normalizeWhatsAppLink("https://whatsapp.com/channel/0029VaExample123"),
        "https://whatsapp.com/channel/0029VaExample123"
    );
    assert.equal(
        normalizeWhatsAppLink("https://chat.whatsapp.com/AbCdEf123456"),
        "https://chat.whatsapp.com/AbCdEf123456"
    );
    assert.equal(normalizeWhatsAppLink("javascript:alert(1)"), "");
    assert.equal(normalizeWhatsAppLink("http://wa.me/919876543210"), "");
});

test("normalizeSocialUrl validates non-WhatsApp platforms strictly as HTTPS", () => {
    assert.equal(normalizeSocialUrl("facebook", "https://facebook.com/wuas"), "https://facebook.com/wuas");
    assert.equal(normalizeSocialUrl("telegram", "https://t.me/wuaschannel"), "https://t.me/wuaschannel");
    assert.equal(normalizeSocialUrl("instagram", "http://instagram.com/wuas"), "");
    assert.equal(normalizeSocialUrl("youtube", "9876543210"), "");
    assert.equal(normalizeSocialUrl("whatsapp", "+91 98765 43210"), "https://wa.me/919876543210");
});

test("normalizeSocialLinksDoc only keeps enabled links with valid URLs", () => {
    const doc = normalizeSocialLinksDoc({
        whatsapp: { rawInput: "+91 98765 43210", enabled: true },
        facebook: { rawInput: "https://facebook.com/wuas", enabled: false },
        instagram: { rawInput: "javascript:alert(1)", enabled: true },
        telegram: { rawInput: "https://t.me/wuas", enabled: true }
    });
    assert.equal(doc.whatsapp.enabled, true);
    assert.equal(doc.whatsapp.url, "https://wa.me/919876543210");
    assert.equal(doc.facebook.enabled, false);
    assert.equal(doc.instagram.enabled, false);
    assert.equal(doc.instagram.url, "");
    assert.equal(doc.telegram.enabled, true);
});

test("sanitizeUpdateLink allows https and safe relative paths only", () => {
    assert.equal(sanitizeUpdateLink("https://wuas.example/post"), "https://wuas.example/post");
    assert.equal(sanitizeUpdateLink("/article.html?id=abc"), "/article.html?id=abc");
    assert.equal(sanitizeUpdateLink("#darses/khulasa"), "#darses/khulasa");
    assert.equal(sanitizeUpdateLink("contact.html"), "contact.html");
    assert.equal(sanitizeUpdateLink("javascript:alert(1)"), "");
    assert.equal(sanitizeUpdateLink("//evil.example/x"), "");
    assert.equal(sanitizeUpdateLink("http://insecure.example"), "");
});

test("normalizeHomeUpdateItem strips HTML, blocks data images, and sorts by order", () => {
    const item = normalizeHomeUpdateItem({
        id: "u1",
        kind: "custom",
        title: "<b>New Release</b>",
        text: "Short <i>note</i>",
        imageUrl: "data:image/png;base64,abc",
        link: "https://example.com/item",
        order: 2,
        dateMs: Date.UTC(2026, 4, 10)
    });
    assert.equal(item.title, "New Release");
    assert.equal(item.text, "Short note");
    assert.equal(item.imageUrl, "");
    assert.equal(item.visible, true);

    const doc = normalizeHomeUpdatesDoc({
        items: [
            { id: "b", kind: "custom", title: "Second", order: 2 },
            { id: "a", kind: "custom", title: "First", order: 1 }
        ]
    });
    assert.deepEqual(doc.items.map(i => i.id), ["a", "b"]);
});

test("formatUpdateDate formats valid dates and ignores empty values", () => {
    assert.equal(formatUpdateDate(0), "");
    assert.match(formatUpdateDate(Date.UTC(2026, 4, 10)), /2026/);
});

test("CSS reduces Home hero banner to ~2.1:1 and keeps footer clear of floating nav", () => {
    const css = fs.readFileSync(path.resolve("styles.css"), "utf8");
    assert.match(css, /\.wuas-banner-slide\s*\{[\s\S]*?aspect-ratio:\s*2\.1\s*\/\s*1/);
    assert.match(css, /\.wuas-footer-inner\s*\{[\s\S]*?padding(?:-bottom)?:\s*[^;]*calc\(var\(--wuas-nav-h\)/);
    assert.match(css, /\.wuas-social-icon-link\s*\{/);
    assert.match(css, /\.wuas-updates-section\s*\{/);
});

test("index.html includes #wuas-footer-social inside .wuas-footer and admin.html wires Updates & Social tab", () => {
    const indexHtml = fs.readFileSync(path.resolve("index.html"), "utf8");
    assert.match(indexHtml, /id="wuas-footer-social"/);
    assert.match(indexHtml, /wuas-footer-links/);

    const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
    assert.match(adminHtml, /data-tab="updates"/);
    assert.match(adminHtml, /id="updates-admin"/);
});

test("DEMO_UPDATE_ITEM and DEFAULT_SOCIAL_LINKS_CONFIG are safe preview-only fallbacks", async () => {
    const { DEMO_UPDATE_ITEM, DEFAULT_SOCIAL_LINKS_CONFIG } = await import("../js/home-settings-store.js");
    assert.equal(DEMO_UPDATE_ITEM.isDemo, true);
    assert.equal(DEMO_UPDATE_ITEM.link, "");
    assert.equal(DEMO_UPDATE_ITEM.imageUrl, "");
    assert.match(DEMO_UPDATE_ITEM.title, /Demo Preview/i);

    for (const key of ["facebook", "whatsapp", "instagram", "youtube", "telegram"]) {
        assert.equal(DEFAULT_SOCIAL_LINKS_CONFIG[key].enabled, false);
        assert.equal(DEFAULT_SOCIAL_LINKS_CONFIG[key].rawInput, "");
        assert.equal(DEFAULT_SOCIAL_LINKS_CONFIG[key].url, "");
    }

    const appJs = fs.readFileSync(path.resolve("app.js"), "utf8");
    assert.ok(!appJs.includes("[DEMO_UPDATE_ITEM]"), "app.js must not show DEMO_UPDATE_ITEM when Firestore is empty");
    assert.match(appJs, /:\s*autoItems;/);
});

console.log(`\nAll ${passed} Home/Updates/Social tests passed.`);
