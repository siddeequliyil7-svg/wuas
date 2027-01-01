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
    normalizeAudioUploadPath,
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

function makeGenerateTokenBody({ pathname, contentType, size, headerBuf }) {
    return {
        type: "blob.generate-client-token",
        payload: {
            pathname,
            callbackUrl: "https://wuas-live.vercel.app/api/upload-audio",
            clientPayload: JSON.stringify({
                contentType,
                size,
                headerBase64: headerBuf.toString("base64")
            }),
            multipart: size > 4 * 1024 * 1024
        }
    };
}

await test("MIME normalization and magic-byte detection accept MP3, M4A, AAC only", () => {
    assert.equal(MAX_BLOB_AUDIO_BYTES, 20 * 1024 * 1024);
    assert.equal(VERCEL_BLOB_MAX_AUDIO_BYTES, 20 * 1024 * 1024);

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

await test("sanitizeBlobAudioPath & normalizeAudioUploadPath enforce safe audio/ prefix and extension", () => {
    assert.equal(sanitizeBlobAudioPath("articles/talk-1", "audio/mpeg"), "audio/articles/talk-1.mp3");
    assert.equal(sanitizeBlobAudioPath("audio/books/book1.wav", "audio/mp4"), "audio/books/book1.wav.m4a");
    assert.equal(sanitizeBlobAudioPath("audio/books/book1.mp3", "audio/aac"), "audio/books/book1.aac");
    assert.throws(() => sanitizeBlobAudioPath("../secrets/key.mp3", "audio/mpeg"), /Invalid audio upload path/);
    assert.throws(() => sanitizeBlobAudioPath("audio/test?bad=1.mp3", "audio/mpeg"), /Invalid audio upload path/);

    assert.equal(normalizeAudioUploadPath("articles/talk-1.mp3", "audio/mpeg"), "audio/articles/talk-1.mp3");
    assert.equal(normalizeAudioUploadPath("../bad.mp3", "audio/mpeg"), "");
});

await test("/api/upload-audio handleUpload enforces method, auth/admin check, missing token, type, magic header, path, and 20 MB limit", async () => {
    const handler405 = createUploadAudioHandler();
    const res405 = createMockRes();
    await handler405({ method: "GET", headers: {} }, res405);
    assert.equal(res405.statusCode, 405);

    const handlerBadEvent = createUploadAudioHandler();
    const resBadEvent = createMockRes();
    await handlerBadEvent({ method: "POST", headers: { "content-type": "application/json" }, body: { type: "unknown" } }, resBadEvent);
    assert.equal(resBadEvent.statusCode, 400);

    const handler403 = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "user@example.com", emailVerified: true }),
        isApprovedAdminFn: () => false
    });
    const res403 = createMockRes();
    await handler403({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "audio/articles/a.mp3",
            contentType: "audio/mpeg",
            size: 1024,
            headerBuf: VALID_MP3_ID3
        })
    }, res403);
    assert.equal(res403.statusCode, 403);

    const handler503 = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => ""
    });
    const res503 = createMockRes();
    await handler503({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "audio/articles/a.mp3",
            contentType: "audio/mpeg",
            size: 1024,
            headerBuf: VALID_MP3_ID3
        })
    }, res503);
    assert.equal(res503.statusCode, 503);

    const handlerCheck = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => "vercel_blob_rw_test_token",
        handleUploadFn: async ({ body, onBeforeGenerateToken }) => {
            const opts = await onBeforeGenerateToken(body.payload.pathname, body.payload.clientPayload, body.payload.multipart);
            return { type: body.type, clientToken: "signed-client-token", opts };
        }
    });

    // Rejects forged HTML magic header
    const resFakeMagic = createMockRes();
    await handlerCheck({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "audio/articles/fake.mp3",
            contentType: "audio/mpeg",
            size: 1024,
            headerBuf: FAKE_HTML
        })
    }, resFakeMagic);
    assert.equal(resFakeMagic.statusCode, 415);

    // Rejects mismatched declared MIME vs magic bytes
    const resMismatch = createMockRes();
    await handlerCheck({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "audio/articles/mismatch.mp3",
            contentType: "audio/mpeg",
            size: 1024,
            headerBuf: VALID_M4A
        })
    }, resMismatch);
    assert.equal(resMismatch.statusCode, 415);

    // Rejects > 20 MB
    const res413 = createMockRes();
    await handlerCheck({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "audio/articles/huge.mp3",
            contentType: "audio/mpeg",
            size: MAX_BLOB_AUDIO_BYTES + 1,
            headerBuf: VALID_MP3_ID3
        })
    }, res413);
    assert.equal(res413.statusCode, 413);
    assert.match(res413.body.error, /20 MB/);

    // Rejects unsafe path outside audio/ or traversal
    const resBadPath = createMockRes();
    await handlerCheck({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: makeGenerateTokenBody({
            pathname: "images/evil.mp3",
            contentType: "audio/mpeg",
            size: 1024,
            headerBuf: VALID_MP3_ID3
        })
    }, resBadPath);
    assert.equal(resBadPath.statusCode, 400);
});

await test("/api/upload-audio issues scoped 20 MB client tokens for MP3/M4A/AAC and verifies completed blobs", async () => {
    const deletedUrls = [];
    const handler = createUploadAudioHandler({
        verifyTokenFn: async () => ({ email: "admin@example.com", emailVerified: true }),
        isApprovedAdminFn: () => true,
        readEnvFn: () => "vercel_blob_rw_test_token",
        delFn: async (url) => { deletedUrls.push(url); },
        fetchFn: async (url) => {
            const payload = url.includes("forged") ? FAKE_HTML : VALID_MP3_ID3;
            return new Response(payload, {
                status: 206,
                headers: { "content-range": `bytes 0-${payload.length - 1}/12345` }
            });
        },
        handleUploadFn: async ({ body, onBeforeGenerateToken, onUploadCompleted }) => {
            if (body.type === "blob.generate-client-token") {
                const opts = await onBeforeGenerateToken(body.payload.pathname, body.payload.clientPayload, body.payload.multipart);
                return { type: body.type, clientToken: "signed-token", opts };
            }
            assert.equal(typeof onUploadCompleted, "function");
            await onUploadCompleted(body.payload);
            return { type: body.type, response: "ok" };
        }
    });

    for (const [buf, mime, ext] of [
        [VALID_MP3_ID3, "audio/mpeg", ".mp3"],
        [VALID_M4A, "audio/mp4", ".m4a"],
        [VALID_AAC, "audio/aac", ".aac"]
    ]) {
        const res = createMockRes();
        await handler({
            method: "POST",
            headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
            body: makeGenerateTokenBody({
                pathname: `audio/articles/sample${ext}`,
                contentType: mime,
                size: 15 * 1024 * 1024,
                headerBuf: buf
            })
        }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.clientToken, "signed-token");
        assert.deepEqual(res.body.opts.allowedContentTypes, [mime]);
        assert.equal(res.body.opts.maximumSizeInBytes, 20 * 1024 * 1024);
        assert.equal(res.body.opts.addRandomSuffix, true);
    }

    // Valid completion passes
    const resOk = createMockRes();
    await handler({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: {
            type: "blob.upload-completed",
            payload: {
                blob: {
                    url: "https://store123.public.blob.vercel-storage.com/audio/articles/good.mp3",
                    pathname: "audio/articles/good.mp3",
                    contentType: "audio/mpeg"
                },
                tokenPayload: JSON.stringify({ expectedMime: "audio/mpeg" })
            }
        }
    }, resOk);
    assert.equal(resOk.statusCode, 200);
    assert.equal(deletedUrls.length, 0);

    // Forged completion deletes blob and returns 415
    const resForged = createMockRes();
    await handler({
        method: "POST",
        headers: { "content-type": "application/json", host: "wuas-live.vercel.app" },
        body: {
            type: "blob.upload-completed",
            payload: {
                blob: {
                    url: "https://store123.public.blob.vercel-storage.com/audio/articles/forged.mp3",
                    pathname: "audio/articles/forged.mp3",
                    contentType: "audio/mpeg"
                },
                tokenPayload: JSON.stringify({ expectedMime: "audio/mpeg" })
            }
        }
    }, resForged);
    assert.equal(resForged.statusCode, 415);
    assert.equal(deletedUrls.length, 1);
});

await test("client helper uploads directly via @vercel/blob/client with Bearer token, headerBase64, and 20 MB limit", async () => {
    assert.equal(sanitizeAudioUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeAudioUrl("data:audio/mpeg;base64,AAAA"), "");
    assert.equal(sanitizeAudioUrl("http://insecure.example/a.mp3"), "");
    assert.equal(sanitizeAudioUrl("https://cdn.example.com/voice.mp3"), "https://cdn.example.com/voice.mp3");

    let captured = null;
    const fakeLargeFile = new Blob([VALID_MP3_ID3, new Uint8Array(5 * 1024 * 1024)], { type: "audio/mp3" });
    const result = await uploadAudioViaServerApi({
        file: fakeLargeFile,
        path: "articles/test.mp3",
        idToken: "fake-id-token",
        uploadFn: async (pathname, file, options) => {
            captured = { pathname, file, options };
            options.onUploadProgress?.({ percentage: 64 });
            return {
                url: `https://blob.example/${pathname}`,
                pathname,
                contentType: options.contentType
            };
        }
    });
    assert.equal(captured.pathname, "audio/articles/test.mp3");
    assert.equal(captured.options.access, "public");
    assert.equal(captured.options.contentType, "audio/mpeg");
    assert.equal(captured.options.multipart, true);
    assert.equal(captured.options.headers.Authorization, "Bearer fake-id-token");
    const sentMeta = JSON.parse(captured.options.clientPayload);
    assert.equal(sentMeta.contentType, "audio/mpeg");
    assert.equal(sentMeta.size, fakeLargeFile.size);
    assert.ok(sentMeta.headerBase64.length > 0);
    assert.equal(result.url, "https://blob.example/audio/articles/test.mp3");

    // Rejects > 20 MB with 20 MB guidance
    await assert.rejects(
        () => uploadAudioViaServerApi({
            file: { size: 20 * 1024 * 1024 + 1, type: "audio/mpeg", name: "big.mp3", slice: () => new Blob([VALID_MP3_ID3]) },
            path: "audio/articles/big.mp3",
            idToken: "fake-id-token",
            uploadFn: async () => { throw new Error("Should not be called"); }
        }),
        /20 MB/
    );
});

await test("schema-validator preserves valid HTTPS audioUrl, blocks unsafe schemes, and defaults audioLocked", () => {
    const saved = validateAndSanitizeArticleForSave({
        title: "Voice Note Article",
        author: "Usthad",
        category: "HISTORY",
        content: "Sample article body text.",
        audioUrl: "https://blob.example/audio/articles/voice.mp3"
    });
    assert.equal(saved.audioUrl, "https://blob.example/audio/articles/voice.mp3");
    assert.equal(saved.audioLocked, false);

    const savedLocked = validateAndSanitizeArticleForSave({
        title: "Locked Chapter Audio",
        author: "Usthad",
        category: "BOOKS",
        content: "Sample chapter body text.",
        audioUrl: "https://blob.example/audio/chapters/ch1.mp3",
        audioLocked: true
    });
    assert.equal(savedLocked.audioLocked, true);

    const blocked = validateAndSanitizeArticleForSave({
        title: "Blocked Audio",
        author: "Usthad",
        category: "HISTORY",
        content: "Sample article body text.",
        audioUrl: "javascript:alert(1)"
    });
    assert.equal(blocked.audioUrl, undefined);
    assert.equal(blocked.audioLocked, false);

    const normalized = normalizeArticleDoc({ title: "A", audioUrl: "https://blob.example/a.m4a" }, "doc1");
    assert.equal(normalized.audioUrl, "https://blob.example/a.m4a");
    assert.equal(normalized.audioLocked, false);

    const normalizedLocked = normalizeArticleDoc({ title: "B", audioUrl: "https://blob.example/b.m4a", audioLocked: true }, "doc2");
    assert.equal(normalizedLocked.audioLocked, true);
});

await test("admin.html and article.html use per-chapter audio & lock controls with legacy fallback and single-active playback", () => {
    const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
    const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");
    const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");

    assert.match(adminHtml, /id="art-audio-file"/);
    assert.match(adminHtml, /id="art-audio-url"/);

    // Book-level controls must be removed from the Book create/edit form
    assert.doesNotMatch(adminHtml, /id="book-audio-file"/);
    assert.doesNotMatch(adminHtml, /id="book-audio-url"/);

    // Per-chapter controls must be present
    assert.match(adminHtml, /id="bm-art-audio-file"/);
    assert.match(adminHtml, /id="bm-art-audio-url"/);
    assert.match(adminHtml, /id="bm-art-audio-clear-btn"/);
    assert.match(adminHtml, /id="bm-art-audio-preview"/);
    assert.match(adminHtml, /id="bm-art-audio-locked"/);

    assert.match(adminHtml, /64–96 kbps mono MP3 or AAC/);
    assert.match(adminHtml, /up to 20 MB/i);
    assert.doesNotMatch(adminHtml, /up to 4 MB/i);
    assert.match(adminJs, /\(max 20 MB\)/);
    assert.match(adminJs, /audio\/chapters/);

    // Reader: per-chapter player, locked prompt, single-active audio, and read-only legacy fallback
    assert.match(articleHtml, /id="art-audio-player-wrap"/);
    assert.match(articleHtml, /!attachedArticles\.some\(ch => sanitizeVoiceAudioUrl\(ch\?\.audioUrl\)\) && sanitizeVoiceAudioUrl\(book\.audioUrl\)/);
    assert.match(articleHtml, /buildVoiceAudioPlayerHtml\(book\.audioUrl, cleanTitle\)/);
    assert.match(articleHtml, /buildVoiceAudioPlayerHtml\(safeChapterAudioUrl, cleanArtTitle, \{ compact: true \}\)/);
    assert.match(articleHtml, /buildLockedVoiceAudioPromptHtml/);
    assert.match(articleHtml, /ensureSingleActiveAudioPlayback\(\)/);
    assert.match(articleHtml, /syncArticleVoiceAudioPlayer\(article\.audioUrl/);
    assert.match(articleHtml, /<audio controls preload="none"/);
});

console.log(`\nTotal passed: ${passed}`);
