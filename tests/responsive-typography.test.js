import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Responsive typography - styles.css has 3-tier responsive system', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');

    // Tier 1: Mobile (< 640px)
    assert.ok(css.includes('--base-article-size: clamp(15.5px, 0.9vw + 12px, 16.5px)'), 'Mobile base article size defined');
    assert.ok(css.includes('--reader-scale: 1'), 'Base reader scale token defined');
    assert.ok(css.includes('--article-font-size: calc(var(--base-article-size, 16px) * var(--reader-scale, 1))'), 'Fluid article font size calculation defined');
    assert.ok(css.includes('--book-title-size: clamp(25px, 5.5vw, 30px)'), 'Mobile book title clamp defined');
    assert.ok(css.includes('--article-title-size: clamp(22px, 5vw, 27px)'), 'Mobile article title clamp defined');

    // Tier 2: Tablet (640px - 1023px)
    assert.ok(css.includes('@media (min-width: 640px)'), 'Tablet breakpoint defined');
    assert.ok(css.includes('--base-article-size: clamp(17px, 1.1vw + 10px, 18.5px)'), 'Tablet base article size defined');
    assert.ok(css.includes('--book-title-size: clamp(32px, 3.2vw + 11px, 40px)'), 'Tablet book title size defined');
    assert.ok(css.includes('--article-title-size: clamp(28px, 2.8vw + 10px, 36px)'), 'Tablet article title size defined');

    // Tier 3: Desktop (>= 1024px)
    assert.ok(css.includes('@media (min-width: 1024px)'), 'Desktop breakpoint defined');
    assert.ok(css.includes('--base-article-size: clamp(18.5px, 0.75vw + 11px, 20.5px)'), 'Desktop base article size defined');
    assert.ok(css.includes('--book-title-size: clamp(38px, 2.6vw + 12px, 46px)'), 'Desktop book title size defined');
    assert.ok(css.includes('--article-title-size: clamp(34px, 2.2vw + 12px, 42px)'), 'Desktop article title size defined');
    assert.ok(css.includes('--reading-max-width: min(72ch, 780px)'), 'Desktop 72ch reading measure defined');
});

test('Responsive typography - Malayalam/English/Arabic line height and measure', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');

    // Line heights
    assert.ok(css.includes('--article-line-height: 1.8'), 'Mobile line-height 1.8 defined');
    assert.ok(css.includes('--article-line-height: 1.82'), 'Tablet line-height 1.82 defined');
    assert.ok(css.includes('--article-line-height: 1.85'), 'Desktop line-height 1.85 defined');

    // Reading column max-width using --reading-max-width
    assert.ok(css.includes('max-width: var(--reading-max-width, min(72ch, 780px)) !important;'), 'Reading column bound to 72ch measure variable');

    // wuas-inline-fs inherits line-height
    assert.ok(css.includes('.wuas-inline-fs {\n    line-height: inherit;\n    display: inline;\n}'), 'Inline font size span inherits line-height cleanly');
});

test('Responsive typography - article.html reader scale and controls', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');

    // Functions exist
    assert.ok(html.includes('function getSavedReaderScale()'), 'getSavedReaderScale function declared');
    assert.ok(html.includes('function applyReaderScale(scale)'), 'applyReaderScale function declared');

    // Uses relative multiplier
    assert.ok(html.includes('currentScale - 0.06'), 'A- decrements relative scale by 0.06');
    assert.ok(html.includes('currentScale + 0.06'), 'A+ increments relative scale by 0.06');

    // Removes fixed pixel overrides
    assert.ok(html.includes('document.documentElement.style.removeProperty("--article-font-size")'), 'Removes static pixel override from html');
    assert.ok(html.includes('contentEl.style.removeProperty("--article-font-size")'), 'Removes static pixel override from content element');

    // Preserves legacy storage compatibility
    assert.ok(html.includes('localStorage.setItem("nuqtha_reader_size_v2", Math.round(18 * clamped))'), 'Stores backward-compatible integer size');
});

test('Zero regression - Videos and Darses remain untouched', () => {
    const mediaUtils = fs.readFileSync(path.resolve(process.cwd(), 'js/media-utils.js'), 'utf-8');
    assert.ok(mediaUtils.includes('parseYouTubeUrl'), 'parseYouTubeUrl intact');
    assert.ok(mediaUtils.includes('detectMediaLinkType'), 'detectMediaLinkType intact');
});

test('Zero regression - Vercel serverless function count stays <= 12', () => {
    const apiFiles = fs.readdirSync(path.resolve(process.cwd(), 'api')).filter(f => f.endsWith('.js'));
    assert.ok(apiFiles.length <= 12, `Total Serverless Functions (${apiFiles.length}) must be <= 12`);
});
