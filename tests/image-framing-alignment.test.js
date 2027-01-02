import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Book chapter cards render as compact 68-72px square minimalist rows without full-width poster banners or Audio pills', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');
    const articleHtml = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');

    // Chapter thumbnail CSS must enforce compact 68px-72px square dimensions even on mobile (< 768px)
    assert.ok(!css.includes('.chapter-thumbnail { flex-basis: auto; width: 100%; max-width: none; }'), 'full-width mobile chapter banner rule removed');
    assert.ok(!css.includes('.book-light-chapter-row .chapter-thumbnail { flex: 0 0 min(40%, 140px);'), 'oversized 40% mobile thumbnail rule removed');
    assert.ok(css.includes('flex: 0 0 68px;\n    width: 68px;\n    height: 68px;\n    max-width: 68px;\n    aspect-ratio: 1 / 1;'), 'compact 68x68 square chapter thumbnail defined');
    assert.ok(css.includes('object-fit: cover;\n    object-position: top center;'), 'chapter thumbnail uses object-cover top framing');

    // article.html must NOT inject parentBook cover posters, center lock overlays, or inline Audio pills on chapter cards
    assert.ok(!articleHtml.includes('if (!effectiveImg && !getDeferredImageAttributes(art) && parentBook)'), 'parentBook poster cover fallback removed from chapter rows');
    assert.ok(!articleHtml.includes('backdrop-blur-[1px] flex items-center justify-center text-white text-lg">🔒</div>'), 'giant image-overlay lock badge removed');
    assert.ok(articleHtml.includes('wuas-chapter-thumb-img w-full h-full object-cover object-top'), 'chapter row thumbnail uses compact top-cropped framing');
    assert.ok(articleHtml.includes('class="chapter-lock-icon inline-flex items-center'), 'lock icon renders only as small inline badge');
    const chaptersFnStart = articleHtml.indexOf('function renderPaginatedChapters(');
    const chaptersFnEnd = articleHtml.indexOf('function attachChapterPrefetch(');
    const chaptersFnBody = articleHtml.slice(chaptersFnStart, chaptersFnEnd);
    assert.ok(!chaptersFnBody.includes('buildVoiceAudioPlayerHtml(safeChapterAudioUrl'), 'Audio pill removed from chapter list cards');
});

test('Updates and editorial thumbnails preserve 4:3 framing, rounded-xl, and full-bleed fill without grey bars', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');
    const appJs = fs.readFileSync(path.resolve(process.cwd(), 'app.js'), 'utf-8');

    // Updates list thumbnails
    const updateThumbMatch = css.match(/\.wuas-update-thumb\s*\{[\s\S]*?\}/);
    assert.ok(updateThumbMatch, '.wuas-update-thumb CSS block exists');
    assert.ok(updateThumbMatch[0].includes('aspect-ratio: 4 / 3'), '.wuas-update-thumb keeps 4/3 aspect ratio');
    assert.ok(updateThumbMatch[0].includes('border-radius: 12px'), '.wuas-update-thumb uses rounded-xl (12px)');
    assert.ok(updateThumbMatch[0].includes('border: 0;'), '.wuas-update-thumb avoids double-border artifact');

    const updateImgMatch = css.match(/\.wuas-update-thumb img,\s*\.wuas-update-thumb-img\s*\{[\s\S]*?\}/);
    assert.ok(updateImgMatch, '.wuas-update-thumb img CSS block exists');
    assert.ok(updateImgMatch[0].includes('height: 100% !important;'), 'overrides mobile img height:auto rule cleanly');
    assert.ok(updateImgMatch[0].includes('object-fit: cover'), '.wuas-update-thumb img fills box cleanly');
    assert.ok(updateImgMatch[0].includes('object-position: top center'), '.wuas-update-thumb img frames subjects from top center');

    // Mobile rule excludes update & chapter thumb images, and appJs stamps explicit dimensions
    assert.ok(css.includes(':not(.wuas-update-thumb-img):not(.wuas-chapter-thumb-img)'), 'mobile global img rule excludes list thumbnails');
    assert.ok(appJs.includes('class="wuas-update-thumb-img" width="96" height="72"'), 'app.js Stamps explicit dimensions & class on Updates thumbnails');
    assert.ok(appJs.includes('object-cover object-[50%_20%]'), 'app.js compact editorial card applies upper focal framing');
});

test('Bottom navigation bar is opaque, docked, and isolated from View all overlap', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');

    const navMatch = css.match(/\.wuas-bottom-nav\s*\{[\s\S]*?\}/);
    assert.ok(navMatch, '.wuas-bottom-nav CSS block exists');
    assert.ok(navMatch[0].includes('bottom: 0;'), '.wuas-bottom-nav docks cleanly at bottom: 0 with zero gap underneath');
    assert.ok(navMatch[0].includes('background: var(--wuas-surface);'), '.wuas-bottom-nav uses solid opaque surface background');
    assert.ok(navMatch[0].includes('isolation: isolate;'), '.wuas-bottom-nav establishes an isolated stacking context');
    assert.ok(!navMatch[0].includes('rgba(255, 255, 255, 0.96)'), 'translucent backdrop removed so View all text never bleeds through');

    const moreBtnMatch = css.match(/\.wuas-home-dark-more-btn\s*\{[\s\S]*?\}/);
    assert.ok(moreBtnMatch && moreBtnMatch[0].includes('margin-block: 0;'), 'View all button does not apply negative vertical margins');
});

test('Article cover and embedded inline images span full width cleanly without horizontal clipping', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf-8');
    const articleHtml = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');

    const coverCssMatch = css.match(/\.article-cover-image\s*\{[\s\S]*?\}/);
    assert.ok(coverCssMatch, '.article-cover-image CSS block exists');
    assert.ok(coverCssMatch[0].includes('width: 100%;'), '.article-cover-image uses width: 100%');
    assert.ok(coverCssMatch[0].includes('max-width: 100%;'), '.article-cover-image uses max-width: 100%');
    assert.ok(coverCssMatch[0].includes('height: auto;'), '.article-cover-image uses height: auto');
    assert.ok(coverCssMatch[0].includes('border-radius: 12px;'), '.article-cover-image uses 12px border radius');
    assert.ok(!coverCssMatch[0].includes('object-fit: cover'), '.article-cover-image does not crop sides');

    const inlineCssMatch = css.match(/\.article-body img,\s*#art-content img,\s*\.article-image-wrap img,\s*\.article-img-wrap img\s*\{[\s\S]*?\}/);
    assert.ok(inlineCssMatch, 'inline article image CSS block exists');
    assert.ok(inlineCssMatch[0].includes('width: 100% !important;'), 'inline article img fills width cleanly');
    assert.ok(inlineCssMatch[0].includes('max-width: 100% !important;'), 'inline article img respects container width');
    assert.ok(inlineCssMatch[0].includes('height: auto !important;'), 'inline article img preserves natural height');
    assert.ok(inlineCssMatch[0].includes('border-radius: 12px !important;'), 'inline article img uses 12px radius');

    assert.ok(articleHtml.includes('id="art-image" src="" alt="" class="article-cover-image w-full max-w-full h-auto block rounded-[12px]"'), '#art-image uses full-width responsive framing');
    assert.ok(!articleHtml.includes('style="aspect-ratio:3/2;object-fit:contain'), 'forced 3:2 aspect-ratio crop removed');
    assert.ok(articleHtml.includes('class="w-full max-w-full h-auto rounded-[12px] block shadow-sm"'), 'markdown inline image renders full-width without horizontal edge clipping');
});

test('Zero regressions across core platform safeguards', () => {
    const apiFiles = fs.readdirSync(path.resolve(process.cwd(), 'api')).filter(f => f.endsWith('.js'));
    assert.ok(apiFiles.length <= 12, `Total Vercel serverless functions (${apiFiles.length}) <= 12`);

    const articleHtml = fs.readFileSync(path.resolve(process.cwd(), 'article.html'), 'utf-8');
    assert.ok(articleHtml.includes('audioLocked'), 'per-chapter audioLocked preserved');
    assert.ok(articleHtml.includes('കേട്ടെഴുത്ത്:'), 'minimalist transcription credit preserved');
    assert.ok(articleHtml.includes('wuas-inline-fs'), 'inline font size controls preserved');
});
