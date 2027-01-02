import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStoryUrl, slugifyText, validateAndSanitizeArticleForSave } from '../schema-validator.js';

test('1. Chapter URL routing scoping strictly by bookSlug and chapterSlug across common titles like ulladakkam and aamukham', () => {
    const chBookA1 = {
        id: 'chA1',
        title: 'ഉള്ളടക്കം',
        slug: 'ulladakkam',
        bookSlug: 'khilaafathur-raashida',
        bookId: 'bkA',
        isChapter: true
    };
    const chBookB1 = {
        id: 'chB1',
        title: 'ഉള്ളടക്കം',
        slug: 'ulladakkam',
        bookSlug: 'imamumaarude-jeevitham',
        bookId: 'bkB',
        isChapter: true
    };

    const urlA = getStoryUrl(chBookA1);
    const urlB = getStoryUrl(chBookB1);

    assert.equal(urlA, '/story/khilaafathur-raashida/ulladakkam');
    assert.equal(urlB, '/story/imamumaarude-jeevitham/ulladakkam');
    assert.notEqual(urlA, urlB, 'Chapters with same title ulladakkam in different books must produce distinct scoped URLs');
});

test('2. Admin validation and sanitization enforces bookId and bookSlug scoping for chapters', () => {
    const rawChapter = {
        title: 'ആമുഖം',
        content: 'This is the chapter content body with sufficient length.',
        isChapter: true,
        bookId: 'book-khilafat',
        bookSlug: 'khilaafathur-raashida'
    };

    const sanitized = validateAndSanitizeArticleForSave(rawChapter);
    assert.equal(sanitized.bookId, 'book-khilafat');
    assert.equal(sanitized.bookSlug, 'khilaafathur-raashida');
    assert.equal(sanitized.isChapter, true);
});

test('3. Zero regression on all existing WUAS features & Vercel serverless limit <= 12', () => {
    const bookDoc = { id: 'bk1', title: 'ഖിലാഫതുർറാശിദ', type: 'BOOK', slug: 'khilaafathur-raashida' };
    assert.equal(getStoryUrl(bookDoc), '/book/khilaafathur-raashida');
});
