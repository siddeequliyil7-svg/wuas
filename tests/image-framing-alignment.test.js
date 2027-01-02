import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Updates and editorial thumbnails preserve 4:3 framing and upper-center focal position', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');
    const appJs = fs.readFileSync(path.resolve(process.cwd(), 'app.js'), 'utf-8');

    // Updates list thumbnails
    const updateThumbMatch = css.match(/\.wuas-update-thumb\s*\{[\s\S]*?\}/);
    assert.ok(updateThumbMatch, '.wuas-update-thumb CSS block exists');
    assert.ok(updateThumbMatch[0].includes('aspect-ratio: 4 / 3'), '.wuas-update-thumb keeps 4/3 aspect ratio');
    assert.ok(updateThumbMatch[0].includes('border-radius: 10px'), '.wuas-update-thumb uses clean 10px radius');

    const updateImgMatch = css.match(/\.wuas-update-thumb img\s*\{[\s\S]*?\}/);
    assert.ok(updateImgMatch, '.wuas-update-thumb img CSS block exists');
    assert.ok(updateImgMatch[0].includes('object-fit: cover'), '.wuas-update-thumb img uses object-fit: cover');
    assert.ok(updateImgMatch[0].includes('object-position: center 20%'), '.wuas-update-thumb img uses upper-center focal framing');

    // Compact editorial row thumbnails
    const rowThumbMatch = css.match(/\.wuas-editorial-row-thumb\s*\{[\s\S]*?\}/);
    assert.ok(rowThumbMatch, '.wuas-editorial-row-thumb CSS block exists');
    assert.ok(rowThumbMatch[0].includes('aspect-ratio: 4 / 3'), '.wuas-editorial-row-thumb uses 4/3 aspect ratio');
    assert.ok(css.includes('.wuas-editorial-row-thumb img') && css.includes('object-position: center 20%'), 'editorial row thumbnail img frames faces cleanly');
    assert.ok(appJs.includes('object-cover object-[50%_20%]'), 'app.js compact card applies upper-center focal class');
});

test('Bottom navigation bar is opaque, docked, and isolated from View all overlap', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');

    const navMatch = css.match(/\.wuas-bottom-nav\s*\{[\s\S]*?\}/);
    assert.ok(navMatch, '.wuas-bottom-nav CSS block exists');
    assert.ok(navMatch[0].includes('bottom: 0;'), '.wuas-bottom-nav docks cleanly at bottom: 0 with zero gap underneath');
    assert.ok(navMatch[0].includes('background: var(--wuas-surface);'), '.wuas-bottom-nav uses solid opaque surface background');
    assert.ok(navMatch[0].includes('isolation: isolate;'), '.wuas-bottom-nav establishes an isolated stacking context');
    assert.ok(!navMatch[0].includes('rgba(255, 255, 255, 0.96)'), 'translucent light backdrop removed so View all text never bleeds through');

    const navDarkMatch = css.match(/html\.dark \.wuas-bottom-nav,\s*body\.dark-mode \.wuas-bottom-nav\s*\{[\s\S]*?\}/);
    assert.ok(navDarkMatch && navDarkMatch[0].includes('background: var(--wuas-surface);'), 'dark mode bottom nav uses opaque surface background');

    const moreBtnMatch = css.match(/\.wuas-home-dark-more-btn\s*\{[\s\S]*?\}/);
    assert.ok(moreBtnMatch && moreBtnMatch[0].includes('margin-block: 0;'), 'View all button does not apply negative vertical margins');
});

test('Article cover and embedded inline images render full frame without horizontal cropping', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');
    const articleHtml = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');

    // styles.css rules
    const coverCssMatch = css.match(/\.article-cover-image\s*\{[\s\S]*?\}/);
    assert.ok(coverCssMatch, '.article-cover-image CSS block exists');
    assert.ok(coverCssMatch[0].includes('width: 100%;'), '.article-cover-image uses width: 100%');
    assert.ok(coverCssMatch[0].includes('height: auto;'), '.article-cover-image uses height: auto');
    assert.ok(coverCssMatch[0].includes('max-height: 460px;'), '.article-cover-image bounds height to 460px');
    assert.ok(coverCssMatch[0].includes('object-fit: contain;'), '.article-cover-image uses object-fit: contain');
    assert.ok(coverCssMatch[0].includes('border-radius: 12px;'), '.article-cover-image uses 12px border radius');
    assert.ok(!coverCssMatch[0].includes('object-fit: cover'), '.article-cover-image no longer crops with object-fit: cover');
    assert.ok(!css.includes('.article-cover-image {\n        height: 450px;'), 'fixed 450px desktop crop removed');

    const inlineCssMatch = css.match(/\.article-body img,\s*#art-content img,\s*\.article-image-wrap img,\s*\.article-img-wrap img\s*\{[\s\S]*?\}/);
    assert.ok(inlineCssMatch, 'inline article image CSS block exists');
    assert.ok(inlineCssMatch[0].includes('max-width: 100% !important;'), 'inline article img respects container width');
    assert.ok(inlineCssMatch[0].includes('height: auto !important;'), 'inline article img preserves natural height');
    assert.ok(inlineCssMatch[0].includes('max-height: 460px;'), 'inline article img bounds height cleanly');
    assert.ok(inlineCssMatch[0].includes('object-fit: contain;'), 'inline article img uses object-fit: contain');
    assert.ok(inlineCssMatch[0].includes('margin: 1.5rem auto !important;'), 'inline article img keeps consistent vertical spacing');
    assert.ok(inlineCssMatch[0].includes('border-radius: 12px !important;'), 'inline article img uses 12px radius');

    // article.html cover and inline markdown image markup
    assert.ok(articleHtml.includes('id="art-image" src="" alt="" class="article-cover-image w-full h-auto max-h-[460px] object-contain rounded-[12px]"'), '#art-image uses object-contain full-frame framing');
    assert.ok(!articleHtml.includes('style="aspect-ratio:3/2;object-fit:contain'), 'forced 3:2 aspect-ratio crop on markdown inline images removed');
    assert.ok(articleHtml.includes('class="w-auto max-w-full h-auto max-h-[460px] rounded-[12px] mx-auto block shadow-sm"'), 'markdown inline image preserves natural width/height without horizontal clipping');
});

test('Zero regressions across core platform safeguards', () => {
    const apiFiles = fs.readdirSync(path.resolve(process.cwd(), 'api')).filter(f => f.endsWith('.js'));
    assert.ok(apiFiles.length <= 12, `Total Vercel serverless functions (${apiFiles.length}) <= 12`);

    const articleHtml = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');
    assert.ok(articleHtml.includes('audioLocked'), 'per-chapter audioLocked preserved');
    assert.ok(articleHtml.includes('കേട്ടെഴുത്ത്:'), 'minimalist transcription credit preserved');
    assert.ok(articleHtml.includes('wuas-inline-fs'), 'inline font size controls preserved');
});
