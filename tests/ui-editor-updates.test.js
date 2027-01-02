import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");
const appJs = fs.readFileSync(path.resolve("app.js"), "utf8");
const stylesCss = fs.readFileSync(path.resolve("styles.css"), "utf8");
const bookDataJs = fs.readFileSync(path.resolve("js/book-data.js"), "utf8");

console.log("Running WUAS 8-update UI, editor, and admin verification checks...");

test("1. Superscript formatting buttons and <sup> rendering exist in editor and readers", () => {
    assert.match(adminHtml, /id="tool-superscript-btn"/);
    assert.match(adminHtml, /id="bm-tool-superscript-btn"/);
    assert.match(adminJs, /toolSuperscriptBtn/);
    assert.match(adminJs, /toggleWrappedMarkup\("<sup>", "<\/sup>"/);
    assert.match(articleHtml, /\.article-body sup/);
    assert.match(articleHtml, /<sup\\b\[\^>\]\*>([\s\S]*?)<\\\/sup>/);
    assert.match(appJs, /<sup\\b\[\^>\]\*>([\s\S]*?)<\\\/sup>/);
});

test("2. Audio player hides native download controls and renders rich reader UI + compact chapter mini control", () => {
    assert.match(articleHtml, /<audio controls preload="none" controlsList="nodownload"/);
    assert.doesNotMatch(articleHtml, /controlsList="[^"]*noplaybackrate/);
    assert.match(articleHtml, /class="wuas-mini-audio-btn"/);
    assert.match(articleHtml, /class="wuas-mini-lock-btn"/);
    assert.match(articleHtml, /class="wuas-voice-audio-player wuas-rich-audio-card/);
    assert.match(articleHtml, /data-audio-scrubber/);
    assert.match(articleHtml, /data-audio-speed/);
    assert.match(articleHtml, /class="hidden wuas-audio-engine"/);
    assert.match(articleHtml, /function initVoiceAudioPlayers/);
    assert.match(stylesCss, /\.wuas-mini-audio-btn/);
    assert.match(stylesCss, /\.wuas-rich-audio-card/);
    assert.match(adminHtml, /id="art-audio-preview"[^>]*controlsList="nodownload"/);
    assert.match(adminHtml, /id="bm-art-audio-preview"[^>]*controlsList="nodownload"/);
});

test("3. Voice Audio / Chapter Audio label header is removed above player controls", () => {
    const start = articleHtml.indexOf("function buildVoiceAudioPlayerHtml");
    const end = articleHtml.indexOf("function initVoiceAudioPlayers");
    assert.ok(start !== -1 && end !== -1 && end > start);
    const fnBody = articleHtml.slice(start, end);
    assert.doesNotMatch(fnBody, />Voice Audio</);
    assert.doesNotMatch(fnBody, />Chapter Audio</);
    assert.match(fnBody, /<audio controls preload="none"/);
});

test("4. Bottom navigation button is renamed to Back to Book with parent-book routing and fallback", () => {
    assert.doesNotMatch(articleHtml, /Back to all stories/i);
    assert.match(articleHtml, /id="bottom-back-btn"/);
    assert.match(articleHtml, /<span>Back to Book<\/span>/);
    assert.match(articleHtml, /function updateBottomBackButton/);
    assert.match(articleHtml, /updateBottomBackButton\(resolvedBookBackUrl/);
});

test("5. Unlock Book CTA uses high-contrast blue-and-white treatment with white/yellow text", () => {
    assert.match(stylesCss, /--on-accent:\s*#FFFFFF/i);
    const unlockRuleMatch = stylesCss.match(/\.book-unlock-button\s*\{[\s\S]*?\}/);
    assert.ok(unlockRuleMatch, ".book-unlock-button CSS rule should exist");
    assert.match(unlockRuleMatch[0], /#ffffff\s*!important/i);
    assert.match(unlockRuleMatch[0], /#0b5ed7/i);
    assert.match(stylesCss, /\.book-unlock-button:hover[\s\S]*?#fef08a/i);
});

test("6. Inline font-size A- / A+ controls exist in editors and render safely in readers", () => {
    assert.match(adminHtml, /id="tool-font-dec-btn"/);
    assert.match(adminHtml, /id="tool-font-inc-btn"/);
    assert.match(adminHtml, /id="bm-tool-font-dec-btn"/);
    assert.match(adminHtml, /id="bm-tool-font-inc-btn"/);
    assert.match(adminJs, /function stepInlineFontSize/);
    assert.match(adminJs, /INLINE_FONT_SCALES/);
    assert.match(articleHtml, /wuas-inline-fs/);
    assert.match(appJs, /wuas-inline-fs/);
});

test("7. Book & chapter transcription credit field exists in Admin and renders on Book & Chapter views", () => {
    assert.match(adminHtml, /id="book-meta-transcription"/);
    assert.match(adminHtml, /id="bm-art-transcription"/);
    assert.match(adminJs, /book-meta-transcription/);
    assert.match(bookDataJs, /transcription:\s*typeof book\.transcription/);
    assert.match(bookDataJs, /transcription:\s*typeof chapter\.transcription/);
    assert.match(articleHtml, /class="book-v2-transcription/);
    assert.match(articleHtml, /കേട്ടെഴുത്ത് \(Transcription\):/);
    assert.match(appJs, /കേട്ടെഴുത്ത്: \$\{escapeHtml\(book\.transcription\)\}/);
});

test("8. BOOK CHAPTERS heading has '& ARTICLES' removed", () => {
    assert.doesNotMatch(articleHtml, /BOOK CHAPTERS & ARTICLES/);
    assert.match(articleHtml, /<span>BOOK CHAPTERS<\/span>/);
    assert.match(articleHtml, /Sequential Reading/);
});

console.log(`\nTotal passed: ${passed}`);
