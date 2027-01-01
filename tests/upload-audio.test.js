import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
    MAX_BLOB_AUDIO_BYTES,
    createUploadAudioHandler,
    detectAudioMimeFromBuffer,
    normalizeAudioMimeType,
    sanitizeBlobAudioPath
} from "../api/upload-audio.js";
import {
    VERCEL_BLOB_MAX_AUDIO_BYTES,
    inferAudioMimeFromFile,
    sanitizeAudioUrl,
    uploadAudioViaServerApi
} from "../js/admin-storage-audio.js";
import { normalizeArticleDoc, validateAndSanitizeArticleForSave } from "../schema-validator.js";

function createMockRes() {
    const headers = {};
    let statusCode = 200;
    let body = null;
    let ended = false;
    return {
        headers,
        get statusCode() { return statusCode; },
        get body() { return body; },
        get ended() { return ended; },
        setHeader(k, v) { headers[k.toLowerCase()] = v; },
        getHeader(k) { return headers[k.toLowerCase()]; },
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; ended = true; return this; },
        end() { ended = true; return this; }
    };
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

const VALID_MP3_ID3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
const VALID_MP3_SYNC = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
const VALID_M4A = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from("ftypM4A ", "ascii"),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from("M4A mp42", "ascii")
]);
const VALID_AAC = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc, 0x00]);
const FAKE_HTML = Buffer.from("<html><script>alert(1)</script></html>", "utf8");

await test("MIME normalization and magic-byte detection accept MP3, M4A, AAC only", () => {
    assert.equal(normalizeAudioMimeType("audio/mp3"), "audio/mpeg");
    assert.equal(normalizeAudioMimeType("audio/x-m4a; charset=binary"), "audio/mp4");
    assert.equal(normalizeAudioMimeType("audio/x-aac"), "audio/aac");

    assert.equal(detectAudioMimeFromBuffer(VALID_MP3_ID3), "audio/mpeg");
    assert.equal(detectAudioMimeFromBuffer(VALID_MP3_SYNC), "audio/mpeg");
    assert.equal(detectAudioMimeFromBuffer(VALID_M4A), "audio/mp4");
    assert.equal(detectAudioMimeFromBuffer(VALID_AAC), "audio/aac");
    assert.equal(detectAudioMimeFromBuffer(FAKE_HTML), "");

    assert.equal(inferAudioMimeFromFile({ name: "talk.m4a", type: "" }), "audio/mp4");
    assert.equal(inferAudioMimeFromFile({ name: "note.aac", type: "" }), "audio/aac");
    assert.equal(inferAudioMimeFromFile({ name: "clip.mp3", type: "audio/mp3" }), "audio/mpeg");
});

await test("sanitizeBlobAudioPath blocks traversal and forces safe audio/ prefix and extension", () => {
    assert.equal(sanitizeBlobAudioPath("articles/talk-1", "audio/mpeg"), "audio/articles/talk-1.mp3");
    assert.equal(sanitizeBlobAudioPath("audio/books/book1.wav", "audio/mp4"), "audio/books/book1.wav.m4a");
    assert.equal(sanitizeBlobAudioPath("audio/books/book1.mp3", "audio/aac"), "audio/books/book1.aac");
    assert.throws(() => sanitizeBlobAudioPath("../secrets/key.mp3", "audio/mpeg"), /Invalid audio upload path/);
    assert.throws(() => sanitizeBlobAudioPath("audio/test?bad=1.mp3", "audio/mpeg"), /Invalid audio upload path/);
});

await test("/api/upload-audio enforces method, auth/admin check, missing token, type, and size limits", async () => {
    const handler405 = createUploadAudioHandler();
    const res405 = createMockRes();
    await handler405({ method: "GET", headers: {} }, res405);
    assert.equal(res405.statusCode, 405);

    const handler403 = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "user@example.com", emailVerified: true }),
        isApprovedAdminFn: () => false
    });
    const res403 = createMockRes();
    await handler403({ method: "POST", headers: { "content-type": "audio/mpeg" }, body: VALID_MP3_ID3 }, res403);
    assert.equal(res403.statusCode, 403);

    const handler503 = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => ""
    });
    const res503 = createMockRes();
    await handler503({ method: "POST", headers: { "content-type": "audio/mpeg" }, body: VALID_MP3_ID3 }, res503);
    assert.equal(res503.statusCode, 503);

    const handler415 = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => "vercel_blob_rw_test_token"
    });
    const res415 = createMockRes();
    await handler415({ method: "POST", headers: { "content-type": "audio/mpeg" }, body: FAKE_HTML }, res415);
    assert.equal(res415.statusCode, 415);

    const res413 = createMockRes();
    await handler415({
        method: "POST",
        headers: { "content-type": "audio/mpeg", "content-length": String(MAX_BLOB_AUDIO_BYTES + 10) },
        body: VALID_MP3_ID3
    }, res413);
    assert.equal(res413.statusCode, 413);
});

await test("/api/upload-audio uploads valid MP3/M4A/AAC via @vercel/blob put() with server token", async () => {
    const calls = [];
    const handler = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => "vercel_blob_rw_test_token",
        putFn: async (pathname, buf, opts) => {
            calls.push({ pathname, size: buf.length, opts });
            return { url: `https://abc.public.blob.vercel-storage.com/${pathname}`, pathname };
        }
    });

    for (const [buf, mime, expectedExt] of [
        [VALID_MP3_ID3, "audio/mpeg", ".mp3"],
        [VALID_M4A, "audio/mp4", ".m4a"],
        [VALID_AAC, "audio/aac", ".aac"]
    ]) {
        const res = createMockRes();
        await handler({
            method: "POST",
            url: `/api/upload-audio?path=audio/articles/sample`,
            headers: { "content-type": mime },
            body: buf
        }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.ok(res.body.url.startsWith("https://"));
        assert.ok(res.body.pathname.endsWith(expectedExt));
    }
    assert.equal(calls.length, 3);
    assert.equal(calls[0].opts.access, "public");
    assert.equal(calls[0].opts.token, "vercel_blob_rw_test_token");
});

await test("client helper rejects bad URLs and uploads valid files with Bearer token", async () => {
    assert.equal(sanitizeAudioUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeAudioUrl("data:audio/mpeg;base64,AAAA"), "");
    assert.equal(sanitizeAudioUrl("http://insecure.example/a.mp3"), "");
    assert.equal(sanitizeAudioUrl("https://cdn.example.com/voice.mp3"), "https://cdn.example.com/voice.mp3");
    assert.equal(VERCEL_BLOB_MAX_AUDIO_BYTES, 4 * 1024 * 1024);

    let captured = null;
    const fakeFile = new Blob([VALID_MP3_ID3], { type: "audio/mpeg" });
    const result = await uploadAudioViaServerApi({
        file: fakeFile,
        path: "audio/articles/test.mp3",
        idToken: "fake-id-token",
        fetchFn: async (url, init) => {
            captured = { url, init };
            return new Response(JSON.stringify({ url: "https://blob.example/audio/articles/test.mp3", pathname: "audio/articles/test.mp3" }), {
                status: 200,
                headers: { "content-type": "application/json" }
            });
        }
    });
    assert.equal(captured.init.headers.Authorization, "Bearer fake-id-token");
    assert.equal(result.url, "https://blob.example/audio/articles/test.mp3");
});

await test("schema-validator preserves valid HTTPS audioUrl and blocks unsafe schemes", () => {
    const saved = validateAndSanitizeArticleForSave({
        title: "Voice Note Article",
        author: "Usthad",
        category: "HISTORY",
        content: "Sample article body text.",
        audioUrl: "https://blob.example/audio/articles/voice.mp3"
    });
    assert.equal(saved.audioUrl, "https://blob.example/audio/articles/voice.mp3");

    const blocked = validateAndSanitizeArticleForSave({
        title: "Blocked Audio",
        author: "Usthad",
        category: "HISTORY",
        content: "Sample article body text.",
        audioUrl: "javascript:alert(1)"
    });
    assert.equal(blocked.audioUrl, undefined);

    const normalized = normalizeArticleDoc({ title: "A", audioUrl: "https://blob.example/a.m4a" }, "doc1");
    assert.equal(normalized.audioUrl, "https://blob.example/a.m4a");
});

await test("admin.html and article.html include Voice Audio fields, 64-96 kbps mono hint, and preload='none' players", () => {
    const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
    const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");

    assert.match(adminHtml, /id="art-audio-file"/);
    assert.match(adminHtml, /id="art-audio-url"/);
    assert.match(adminHtml, /id="book-audio-file"/);
    assert.match(adminHtml, /id="book-audio-url"/);
    assert.match(adminHtml, /64–96 kbps mono MP3 or AAC/);
    assert.match(articleHtml, /id="art-audio-player-wrap"/);
    assert.match(articleHtml, /buildVoiceAudioPlayerHtml\(book\.audioUrl/);
    assert.match(articleHtml, /syncArticleVoiceAudioPlayer\(article\.audioUrl/);
    assert.match(articleHtml, /<audio controls preload="none"/);
});

console.log(`\nTotal passed: ${passed}`);
