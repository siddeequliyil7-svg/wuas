import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createService, maskPhoneNumber } from "../server/core.js";
import { buildUsersCsv, filterSortPaginateUsers, maskPhoneForAdmin } from "../js/analytics-core.js";

function setup({ allowLogin = "false", logs = [] } = {}) {
  const db = new Map();
  let queue = Promise.resolve();
  let time = 1e12;
  const store = {
    tx: (fn) =>
      (queue = queue.catch(() => {}).then(() =>
        fn({
          get: async (c, id) => structuredClone(db.get(c + "/" + id)),
          set: (c, id, d) => db.set(c + "/" + id, d)
        })
      ))
  };
  const logger = {
    info: (event, meta) => logs.push({ level: "info", event, meta }),
    warn: (event, meta) => logs.push({ level: "warn", event, meta }),
    error: (event, meta) => logs.push({ level: "error", event, meta })
  };
  const env = {
    WA_BUSINESS_NUMBER: "15550000000",
    WA_PHONE_NUMBER_ID: "PN",
    WA_BUSINESS_ACCOUNT_ID: "WABA",
    META_APP_SECRET: "s",
    WA_VERIFY_TOKEN: "v",
    ALLOW_WHATSAPP_LOGIN: allowLogin
  };
  const s = createService({ store, env, now: () => time, logger });
  const begin = () =>
    s.start({
      email: "a@gmail.com",
      name: "A",
      phoneE164: "+15551234567",
      ip: "1",
      sessionId: "sid"
    });
  const send = (r, { from = "15551234567", phone = "PN", id = "m1", sig } = {}) => {
    const raw = Buffer.from(
      JSON.stringify({
        entry: [
          {
            id: "WABA",
            changes: [
              {
                value: {
                  metadata: { phone_number_id: phone },
                  messages: [
                    {
                      id,
                      from,
                      type: "text",
                      text: { body: new URL(r.waUrl).searchParams.get("text") }
                    }
                  ]
                }
              }
            ]
          }
        ]
      })
    );
    return s.webhook(
      raw,
      sig ?? "sha256=" + crypto.createHmac("sha256", "s").update(raw).digest("hex")
    );
  };
  return { s, db, begin, send, wait: (ms) => (time += ms), logs };
}

const state = async (s, r) => (await s.status(r.statusToken)).status;

test("valid match, one-time use, and redacted logging", async () => {
  const logs = [];
  const { s, db, begin, send } = setup({ logs });
  const r = await begin();
  assert.equal(r.http, 200);
  assert.equal((await send(r)).http, 200);
  assert.equal(await state(s, r), "verified");
  assert.equal((await s.complete(r.statusToken, "other")).http, 401);
  const done = await s.complete(r.statusToken, "sid");
  assert.equal(done.http, 200);
  assert.equal(done.verificationMethod, "whatsapp_reverse_otp");
  assert.equal((await s.complete(r.statusToken, "sid")).http, 409);

  const user = db.get("users/" + done.uid);
  assert.equal(user.verificationMethod, "whatsapp_reverse_otp");
  assert.equal(user.verificationStatus, "verified");
  assert.equal(user.phoneVerified, true);
  assert.equal(user.emailVerified, false);

  const serializedLogs = JSON.stringify(logs);
  assert.doesNotMatch(serializedLogs, /15551234567/);
  assert.doesNotMatch(serializedLogs, /a@gmail\.com/);
  assert.equal(maskPhoneNumber("+15551234567"), "***4567");
  assert.ok(!serializedLogs.includes(r.statusToken));
});

test("webhook handshake verifies token in constant time", () => {
  const { s } = setup();
  const ok = s.handshake(
    new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "v",
      "hub.challenge": "12345"
    })
  );
  assert.deepEqual(ok, { http: 200, body: "12345" });

  const bad = s.handshake(
    new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "wrong",
      "hub.challenge": "12345"
    })
  );
  assert.equal(bad.http, 403);
});

for (const [label, opts] of [
  ["wrong sender", { from: "15559999999" }],
  ["hidden sender / BSUID only", { from: null }],
  ["wrong recipient", { phone: "X" }]
]) {
  test(label, async () => {
    const { s, begin, send } = setup();
    const r = await begin();
    await send(r, opts);
    assert.equal(await state(s, r), "pending");
  });
}

test("expired and replayed", async () => {
  const { s, begin, send, wait } = setup();
  const r = await begin();
  wait(600_001);
  await send(r);
  assert.equal(await state(s, r), "expired");
  const r2 = await begin();
  await send(r2, { id: "m2" });
  await s.complete(r2.statusToken, "sid");
  await send(r2, { id: "m3" });
  assert.equal(await state(s, r2), "expired");
});

test("forged signature", async () => {
  const { s, begin, send } = setup();
  const r = await begin();
  assert.equal((await send(r, { sig: "sha256=bad" })).http, 403);
  assert.equal(await state(s, r), "pending");
});

test("unauthorized polling", async () => {
  const { s, begin } = setup();
  const r = await begin();
  assert.equal((await s.status(r.statusToken + "x")).http, 401);
});

test("rate limit", async () => {
  const { begin } = setup();
  for (let i = 0; i < 5; i++) assert.equal((await begin()).http, 200);
  assert.equal((await begin()).http, 429);
});

test("existing account login is blocked by default", async () => {
  const { s, begin, send } = setup();
  for (const [i, http] of [200, 403].entries()) {
    const r = await begin();
    await send(r, { id: "n" + i });
    assert.equal((await s.complete(r.statusToken, "sid")).http, http);
  }
});

test("existing account login allowed only when ALLOW_WHATSAPP_LOGIN=true", async () => {
  const { s, begin, send } = setup({ allowLogin: "true" });
  for (const [i, http] of [200, 200].entries()) {
    const r = await begin();
    await send(r, { id: "ok" + i });
    assert.equal((await s.complete(r.statusToken, "sid")).http, http);
  }
});

test("vercel.json, env, firestore rules/indexes, and admin analytics integration", () => {
  const vercel = JSON.parse(fs.readFileSync(path.resolve("vercel.json"), "utf8"));
  assert.equal(vercel.rewrites[0].source, "/webhook/whatsapp");
  assert.equal(vercel.rewrites[0].destination, "/api/webhook/whatsapp");

  const envExample = fs.readFileSync(path.resolve(".env.example"), "utf8");
  for (const key of [
    "WA_BUSINESS_NUMBER",
    "WA_PHONE_NUMBER_ID",
    "WA_BUSINESS_ACCOUNT_ID",
    "META_APP_SECRET",
    "WA_VERIFY_TOKEN",
    "ALLOW_WHATSAPP_LOGIN"
  ]) {
    assert.match(envExample, new RegExp(`^${key}=`, "m"));
    assert.doesNotMatch(envExample, new RegExp(`VITE_${key}`));
  }
  assert.match(envExample, /^ALLOW_WHATSAPP_LOGIN=false$/m);

  const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
  assert.match(rules, /match \/whatsapp_challenges\/\{docId\}/);
  assert.match(rules, /match \/whatsapp_messages\/\{docId\}/);
  assert.match(rules, /match \/whatsapp_rate_limits\/\{docId\}/);

  const indexes = JSON.parse(fs.readFileSync(path.resolve("firestore.indexes.json"), "utf8"));
  const ttlGroups = indexes.fieldOverrides.filter((f) => f.ttl === true && f.fieldPath === "expiresAt").map((f) => f.collectionGroup);
  assert.deepEqual(ttlGroups.sort(), ["whatsapp_challenges", "whatsapp_messages", "whatsapp_rate_limits"]);

  const users = [
    {
      uid: "wa_abc123",
      name: "Aisha",
      email: "aisha@gmail.com",
      phoneNumber: "+919876543210",
      provider: "whatsapp_reverse_otp",
      verificationMethod: "whatsapp_reverse_otp",
      verificationStatus: "verified",
      phoneVerified: true,
      loginCount: 1,
      createdAt: Date.now()
    }
  ];
  const filtered = filterSortPaginateUsers(users, new Map(), { filter: "whatsapp" });
  assert.equal(filtered.items.length, 1);
  assert.equal(maskPhoneForAdmin("+919876543210"), "***3210");
  const csv = buildUsersCsv(users, new Map());
  assert.match(csv, /whatsapp_reverse_otp/);
  assert.match(csv, /\*\*\*3210/);
  assert.doesNotMatch(csv, /9876543210/);

  const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
  assert.match(adminHtml, /value="whatsapp"/);
  assert.match(adminHtml, /Method \/ Status/);
});
