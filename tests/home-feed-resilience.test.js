import assert from "node:assert/strict";
import homeFeedHandler, { resetHomeFeedCacheForTests } from "../api/home-feed.js";

function invokeHandler() {
  let statusCode = 0;
  let bodyStr = "";
  const headers = {};
  return homeFeedHandler(
    { query: {}, url: "/api/home-feed" },
    {
      setHeader: (k, v) => { headers[k] = v; },
      status: (code) => {
        statusCode = code;
        return { send: (text) => { bodyStr = text; } };
      }
    }
  ).then(() => ({ statusCode, headers, json: JSON.parse(bodyStr) }));
}

function makeDoc(col, id, title) {
  return {
    document: {
      name: `projects/nuqtha-c0900/databases/(default)/documents/${col}/${id}`,
      fields: {
        title: { stringValue: title },
        status: { stringValue: "published" },
        updatedAt: { timestampValue: "2026-12-05T10:00:00.000Z" }
      }
    }
  };
}

const origFetch = globalThis.fetch;
let passed = 0;

async function test(name, fn) {
  resetHomeFeedCacheForTests();
  try {
    await fn();
    console.log(`PASS: ${name}`);
    passed++;
  } finally {
    globalThis.fetch = origFetch;
  }
}

await test("caches healthy home-feed response and deduplicates concurrent requests", async () => {
  let runQueryCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    if (u.includes(":runQuery")) {
      runQueryCalls++;
      await new Promise(r => setTimeout(r, 30));
      if (body.includes('"collectionId":"articles"')) return new Response(JSON.stringify([makeDoc("articles", "a1", "Art 1")]), { status: 200 });
      if (body.includes('"collectionId":"books"')) return new Response(JSON.stringify([makeDoc("books", "b1", "Book 1")]), { status: 200 });
    }
    if (u.includes("/settings/meta")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: [] }), { status: 200 });
  };

  const [r1, r2, r3] = await Promise.all([invokeHandler(), invokeHandler(), invokeHandler()]);
  assert.equal(runQueryCalls, 2, "Concurrent requests must share 1 articles + 1 books query");
  assert.equal(r1.statusCode, 200);
  assert.equal(r2.json.articles.length, 1);
  assert.equal(r3.json.books.length, 1);

  // Subsequent warm call hits in-memory cache with 0 extra queries
  const r4 = await invokeHandler();
  assert.equal(runQueryCalls, 2, "Cached call must not hit Firestore again");
  assert.equal(r4.statusCode, 200);
  assert.ok(r4.headers["Cache-Control"].includes("s-maxage=60"));
});

await test("retries transient 429 with backoff and succeeds", async () => {
  let artAttempts = 0;
  let bookAttempts = 0;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    if (u.includes(":runQuery") && body.includes('"collectionId":"articles"')) {
      artAttempts++;
      if (artAttempts === 1) return new Response("quota", { status: 429, headers: { "retry-after": "0.05" } });
      return new Response(JSON.stringify([makeDoc("articles", "a1", "Recovered Art")]), { status: 200 });
    }
    if (u.includes(":runQuery") && body.includes('"collectionId":"books"')) {
      bookAttempts++;
      return new Response(JSON.stringify([makeDoc("books", "b1", "Book 1")]), { status: 200 });
    }
    if (u.includes("/settings/meta")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: [] }), { status: 200 });
  };

  const res = await invokeHandler();
  assert.equal(res.statusCode, 200);
  assert.equal(artAttempts, 2);
  assert.equal(bookAttempts, 1);
  assert.equal(res.json.articles[0].id, "a1");
  assert.equal(res.json.degraded, undefined);
});

await test("returns safe fallback JSON on cold-start 429 and enforces cooldown", async () => {
  let runQueryCalls = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(":runQuery")) {
      runQueryCalls++;
      return new Response("quota", { status: 429 });
    }
    if (u.includes("/settings/meta")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: [] }), { status: 200 });
  };

  const r1 = await invokeHandler();
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.json.degraded, true);
  assert.equal(r1.json.error, "rate_limited");
  assert.deepEqual(r1.json.articles, []);
  assert.deepEqual(r1.json.books, []);
  assert.ok(Number(r1.headers["Retry-After"]) > 0);
  const callsAfterFirst = runQueryCalls;

  // Immediate follow-up call must short-circuit during cooldown (0 new Firestore calls)
  const r2 = await invokeHandler();
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.json.error, "rate_limited");
  assert.equal(runQueryCalls, callsAfterFirst, "Cooldown must prevent re-hammering Firestore");
});

await test("preserves healthy collection on partial 429 failure", async () => {
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    if (u.includes(":runQuery") && body.includes('"collectionId":"articles"')) {
      return new Response(JSON.stringify([makeDoc("articles", "a1", "Art Live")]), { status: 200 });
    }
    if (u.includes(":runQuery") && body.includes('"collectionId":"books"')) {
      return new Response("quota", { status: 429 });
    }
    if (u.includes("/settings/meta")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ documents: [] }), { status: 200 });
  };

  const res = await invokeHandler();
  assert.equal(res.statusCode, 200);
  assert.equal(res.json.degraded, true);
  assert.equal(res.json.articles.length, 1);
  assert.equal(res.json.articlesLive, true);
  assert.equal(res.json.booksLive, false);
});

console.log(`\nALL ${passed} HOME-FEED RESILIENCE TESTS PASSED`);
