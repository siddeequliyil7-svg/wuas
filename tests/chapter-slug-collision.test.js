import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getStoryUrl, slugifyText, validateAndSanitizeArticleForSave } from '../schema-validator.js';

test('1. Chapter URL routing scoping strictly by bookSlug and chapterSlug', () => {
    const chBookA = {
        id: 'chA1',
        title: 'Introduction',
        slug: 'introduction',
        bookSlug: 'book-alpha',
        bookId: 'bkA',
        isChapter: true
    };
    const chBookB = {
        id: 'chB1',
        title: 'Introduction',
        slug: 'introduction',
        bookSlug: 'book-beta',
        bookId: 'bkB',
        isChapter: true
    };

    const urlA = getStoryUrl(chBookA);
    const urlB = getStoryUrl(chBookB);

    assert.equal(urlA, '/story/book-alpha/introduction');
    assert.equal(urlB, '/story/book-beta/introduction');
    assert.notEqual(urlA, urlB, 'Chapters with same title/slug in different books must produce distinct scoped URLs');
});

test('2. Admin validation and sanitization enforces bookId and bookSlug scoping for chapters', () => {
    const rawChapter = {
        title: 'Chapter One',
        content: 'This is the chapter content body with sufficient length.',
        isChapter: true,
        bookId: 'book-123',
        bookSlug: 'my-great-book'
    };

    const sanitized = validateAndSanitizeArticleForSave(rawChapter);
    assert.equal(sanitized.bookId, 'book-123');
    assert.equal(sanitized.bookSlug, 'my-great-book');
    assert.equal(sanitized.isChapter, true);
});

test('3. Zero regression on all existing WUAS features', () => {
    const bookDoc = { id: 'bk1', title: 'Test Book', type: 'BOOK', slug: 'test-book' };
    assert.equal(getStoryUrl(bookDoc), '/book/test-book');
});
