import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
    parseYouTubeUrl,
    detectMediaLinkType,
    isSafeHttpsUrl,
    isTelegramHttpsUrl,
    stripHtmlAndControl,
    parseBulkMediaLines
} from "../js/media-utils.js";
import { createTrackViewHandler } from "../api/track-view.js";

function makeMockRes() {
    const out = { statusCode: 200, headers: {}, body: null };
    return {
        out,
        setHeader(k, v) { out.headers[k] = v; },
        getHeader(k) { return out.headers[k]; },
        status(code) { out.statusCode = code; return this; },
        json(obj) { out.body = obj; return this; },
        end() { return this; }
    };
}

let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`PASS: ${name}`);
    } catch (err) {
        console.error(`FAIL: ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

// 1. YouTube URL parser tests
await test("parseYouTubeUrl accepts watch, youtu.be, shorts, embed, live, and playlist URLs", () => {
    const vid = "dQw4w9WgXcQ";
    for (const url of [
        `https://www.youtube.com/watch?v=${vid}`,
        `https://m.youtube.com/watch?v=${vid}&t=10s`,
        `https://youtu.be/${vid}`,
        `https://www.youtube.com/shorts/${vid}`,
        `https://www.youtube.com/embed/${vid}`,
        `https://www.youtube.com/live/${vid}`
    ]) {
        const res = parseYouTubeUrl(url);
        assert.equal(res.valid, true, `Expected valid for ${url}`);
        assert.equal(res.videoId, vid);
        assert.ok(res.embedUrl.startsWith("https://www.youtube-nocookie.com/embed/"));
        assert.equal(res.thumbnailUrl, `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
    }

    const pl = parseYouTubeUrl("https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf");
    assert.equal(pl.valid, true);
    assert.equal(pl.kind, "playlist");
    assert.ok(pl.embedUrl.includes("videoseries?list="));
});

await test("parseYouTubeUrl & isSafeHttpsUrl reject javascript:, data:, http:, and spoofed hosts", () => {
    for (const bad of [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://evil.com/watch?v=dQw4w9WgXcQ",
        "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
        "https://user:pass@youtube.com/watch?v=dQw4w9WgXcQ",
        ""
    ]) {
        assert.equal(parseYouTubeUrl(bad).valid, false, `Expected rejected YT: ${bad}`);
    }
    assert.equal(isSafeHttpsUrl("http://example.com"), false);
    assert.equal(isSafeHttpsUrl("javascript:void(0)"), false);
    assert.equal(isSafeHttpsUrl("https://t.me/wuaschannel/10"), true);
    assert.equal(isTelegramHttpsUrl("https://t.me/wuaschannel/10"), true);
    assert.equal(detectMediaLinkType("https://t.me/wuaschannel/10"), "telegram");
    assert.equal(detectMediaLinkType("https://example.org/notes"), "link");
});

await test("stripHtmlAndControl strips HTML tags & script blocks safely", () => {
    const clean = stripHtmlAndControl('<script>alert(1)</script><b>Khulasa</b>\x00 Class  1', 100);
    assert.equal(clean, "Khulasa Class 1");
});

await test("parseBulkMediaLines handles both raw URLs and title | URL format", () => {
    const parsed = parseBulkMediaLines("https://youtu.be/dQw4w9WgXcQ\n\n<b>Lesson 2</b> | https://t.me/chan/42\n");
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].title, "");
    assert.equal(parsed[0].url, "https://youtu.be/dQw4w9WgXcQ");
    assert.equal(parsed[1].title, "Lesson 2");
    assert.equal(parsed[1].url, "https://t.me/chan/42");
});

// 2. /api/youtube-meta security contract (static + dynamic)
await test("api/youtube-meta enforces verified admin auth and fixed oEmbed host", () => {
    const src = fs.readFileSync(path.resolve("api/youtube-meta.js"), "utf8");
    assert.ok(src.includes("verifyFirebaseIdToken"), "Must verify Firebase ID token");
    assert.ok(src.includes("emailVerified"), "Must check emailVerified");
    assert.ok(src.includes("isApprovedServerAdmin"), "Must check approved admin");
    assert.ok(src.includes("https://www.youtube.com/oembed?url="), "Must use fixed oEmbed URL");
    assert.ok(src.includes("parseYouTubeUrl"), "Must validate URL before fetching");
});

// 3. /api/track-view support for video & dars_class (published vs draft + admin exclusion + dedup)
await test("/api/track-view counts published video and rejects draft video", async () => {
    const store = new Map([
        ["video_items/vidPub1", { exists: true, data: { status: "published", title: "Pub Video" }, updateTime: "t1" }],
        ["video_items/vidDraft1", { exists: true, data: { status: "draft", title: "Draft Video" }, updateTime: "t1" }],
        ["dars_classes/clsPub1", { exists: true, data: { status: "published", title: "Class 1", categoryId: "dars-khulasa" }, updateTime: "t1" }]
    ]);
    let committed = [];
    const handler = createTrackViewHandler({
        getServiceToken: async () => "svc-tok",
        firestoreGetDocument: async (docPath) => store.get(docPath) || { exists: false },
        firestoreCommitWrites: async (writes) => { committed.push(writes); },
        checkRateLimit: () => ({ allowed: true }),
        now: () => 1735600000000
    });

    // Published video counts
    const res1 = makeMockRes();
    await handler({
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0" },
        body: { itemType: "video", itemId: "vidPub1", deviceId: "dev_1234567890" }
    }, res1);
    assert.equal(res1.out.statusCode, 200);
    assert.equal(res1.out.body.counted, true);
    assert.equal(res1.out.body.itemType, "video");
    assert.equal(committed.length, 1);

    // Draft video rejected
    const res2 = makeMockRes();
    await handler({
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0" },
        body: { itemType: "video", itemId: "vidDraft1", deviceId: "dev_1234567890" }
    }, res2);
    assert.equal(res2.out.statusCode, 200);
    assert.equal(res2.out.body.counted, false);
    assert.equal(res2.out.body.reason, "unpublished");

    // Published dars_class counts
    const res3 = makeMockRes();
    await handler({
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0" },
        body: { itemType: "dars_class", itemId: "clsPub1", bookId: "dars-khulasa", deviceId: "dev_1234567890" }
    }, res3);
    assert.equal(res3.out.statusCode, 200);
    assert.equal(res3.out.body.counted, true);
    assert.equal(res3.out.body.itemType, "dars_class");
    assert.equal(res3.out.body.bookId, "dars-khulasa");
});

await test("/api/track-view excludes approved admins for videos", async () => {
    const handler = createTrackViewHandler({
        verifyFirebaseIdToken: async () => ({ uid: "admin1", email: "admin@wuas.org" }),
        isApprovedServerAdmin: () => true
    });
    const res = makeMockRes();
    await handler({
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0", authorization: "Bearer fake-token" },
        body: { itemType: "video", itemId: "vidPub1", deviceId: "dev_1234567890" }
    }, res);
    assert.equal(res.out.statusCode, 200);
    assert.equal(res.out.body.counted, false);
    assert.equal(res.out.body.reason, "admin_excluded");
});

// 4. firestore.rules & firestore.indexes.json checks
await test("firestore.rules covers video_items, dars_categories, dars_classes with draft protection", () => {
    const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
    for (const col of ["video_items", "dars_categories", "dars_classes"]) {
        assert.ok(rules.includes(`match /${col}/`), `Missing match block for ${col}`);
    }
    assert.ok(rules.includes("resource.data.status == 'published'"), "Public read must require published status");
    assert.ok(rules.includes("isApprovedAdmin()"), "Writes must require approved admin");
    assert.ok(rules.includes("isHttpsUrl"), "Rules must enforce HTTPS URLs");
});

await test("firestore.indexes.json includes composite indexes for new collections", () => {
    const idx = JSON.parse(fs.readFileSync(path.resolve("firestore.indexes.json"), "utf8"));
    const cols = new Set((idx.indexes || []).map((i) => i.collectionGroup));
    assert.ok(cols.has("video_items"));
    assert.ok(cols.has("dars_categories"));
    assert.ok(cols.has("dars_classes"));
});

// 5. Public zero-date & player-sheet & admin reorder source checks
await test("public Videos, Darses, Articles, Books have no dates and player sheet is accessible", () => {
    const appSrc = fs.readFileSync(path.resolve("app.js"), "utf8");
    assert.equal(appSrc.includes("book.date || 'Recent Issue'"), false, "Books date line must stay removed");
    assert.ok(appSrc.includes("openYouTubePlayerSheet"), "Videos/Darses must open in-app player sheet");
    assert.ok(appSrc.includes("trackMediaOpen"), "Must dispatch view beacon for videos/dars classes");

    const sheetSrc = fs.readFileSync(path.resolve("js/player-sheet.js"), "utf8");
    assert.ok(sheetSrc.includes('role", "dialog"') || sheetSrc.includes('role="dialog"'));
    assert.ok(sheetSrc.includes("aria-modal"));
    assert.ok(sheetSrc.includes("Escape"));
    assert.ok(sheetSrc.includes("YouTube-ൽ തുറക്കുക"));

    const darsAdminSrc = fs.readFileSync(path.resolve("admin-darses.js"), "utf8");
    assert.ok(darsAdminSrc.includes("uploadImageViaServerApi"), "Dars cover upload must use Vercel Blob helper");
    assert.ok(darsAdminSrc.includes("dars-delete-confirm-input"), "Category delete must require exact name confirmation");
});

console.log(`\nTotal passed: ${passed}`);
