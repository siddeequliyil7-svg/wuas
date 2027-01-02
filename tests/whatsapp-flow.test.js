import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createService, maskPhoneNumber } from "../server/core.js";
import { createWhatsAppHandler } from "../api/whatsapp.js";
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
  assert.equal(vercel.rewrites[0].destination, "/api/whatsapp?action=webhook");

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

function countApiFiles(dirPath) {
  let count = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) count += countApiFiles(full);
    else if (entry.isFile()) count += 1;
  }
  return count;
}

test("Vercel Hobby serverless function limit (<= 12) and consolidated /api/whatsapp handler", async () => {
  const apiCount = countApiFiles(path.resolve("api"));
  assert.ok(apiCount <= 12, `Expected <= 12 files under api/, found ${apiCount}`);
  assert.equal(fs.existsSync(path.resolve("api/get-chapter.js")), false);
  assert.equal(fs.existsSync(path.resolve("api/whatsapp/start.js")), false);
  assert.equal(fs.existsSync(path.resolve("api/webhook/whatsapp.js")), false);

  const { s } = setup();
  const wa = createWhatsAppHandler({
    getService: () => s,
    createCustomToken: async (uid) => `custom-tok-${uid}`
  });

  // 1. Webhook handshake via rewritten /webhook/whatsapp?action=webhook
  const handshakeReq = new Request("https://nuqtha.vercel.app/api/whatsapp?action=webhook&hub.mode=subscribe&hub.verify_token=v&hub.challenge=98765");
  const handshakeRes = await wa.GET(handshakeReq);
  assert.equal(handshakeRes.status, 200);
  assert.equal(await handshakeRes.text(), "98765");

  // 2. Start verification (?action=start)
  const startReq = new Request("https://nuqtha.vercel.app/api/whatsapp?action=start", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "1.2.3.4" },
    body: JSON.stringify({ name: "Aisha", email: "aisha@gmail.com", phone: "9876543210", country: "IN" })
  });
  const startRes = await wa.POST(startReq);
  assert.equal(startRes.status, 200);
  const startJson = await startRes.json();
  assert.ok(startJson.statusToken);
  assert.ok(startJson.waUrl.includes("wa.me"));
  const setCookie = startRes.headers.get("set-cookie") || "";
  const sidMatch = /wa_sid=([a-f0-9]+)/.exec(setCookie);
  assert.ok(sidMatch && sidMatch[1]);
  assert.match(setCookie, /Path=\/api\/whatsapp/);

  // 3. Meta signed webhook POST (?action=webhook)
  const webhookPayload = Buffer.from(JSON.stringify({
    entry: [{
      id: "WABA",
      changes: [{
        value: {
          metadata: { phone_number_id: "PN" },
          messages: [{
            id: "msg-consolidated-1",
            from: "919876543210",
            type: "text",
            text: { body: new URL(startJson.waUrl).searchParams.get("text") }
          }]
        }
      }]
    }]
  }));
  const sig = "sha256=" + crypto.createHmac("sha256", "s").update(webhookPayload).digest("hex");
  const webhookReq = new Request("https://nuqtha.vercel.app/api/whatsapp?action=webhook", {
    method: "POST",
    headers: { "x-hub-signature-256": sig },
    body: webhookPayload
  });
  const webhookRes = await wa.POST(webhookReq);
  assert.equal(webhookRes.status, 200);

  // 4. Status polling (?action=status)
  const statusReq = new Request("https://nuqtha.vercel.app/api/whatsapp?action=status", {
    method: "GET",
    headers: { Authorization: `Bearer ${startJson.statusToken}` }
  });
  const statusRes = await wa.GET(statusReq);
  assert.equal(statusRes.status, 200);
  assert.equal((await statusRes.json()).status, "verified");

  // 5. Complete sign-in (?action=complete)
  const completeReq = new Request("https://nuqtha.vercel.app/api/whatsapp?action=complete", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${startJson.statusToken}`,
      Cookie: `wa_sid=${sidMatch[1]}`,
      Host: "nuqtha.vercel.app",
      Origin: "https://nuqtha.vercel.app"
    }
  });
  const completeRes = await wa.POST(completeReq);
  assert.equal(completeRes.status, 200);
  const completeJson = await completeRes.json();
  assert.match(completeJson.firebaseToken, /^custom-tok-/);
});
