import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  EMAIL_OTP_COOLDOWN_MS,
  EMAIL_OTP_MAX_ATTEMPTS,
  EMAIL_OTP_RATE_LIMIT_EMAIL,
  EMAIL_OTP_RATE_LIMIT_IP,
  EMAIL_OTP_TTL_MS,
  createEmailOtpService,
  resolveSmtpConfig
} from "../server/email-otp.js";
import { createWhatsAppHandler } from "../api/whatsapp.js";

function createMemoryStore() {
  const data = new Map();
  const key = (col, id) => `${col}/${id}`;
  return {
    data,
    getDoc(col, id) {
      return data.get(key(col, id));
    },
    listDocs(col) {
      const prefix = `${col}/`;
      const out = [];
      for (const [k, v] of data.entries()) {
        if (k.startsWith(prefix)) out.push([k.slice(prefix.length), v]);
      }
      return out;
    },
    async tx(fn) {
      const staged = new Map();
      const txAdapter = {
        async get(col, id) {
          const k = key(col, id);
          if (staged.has(k)) return staged.get(k);
          return data.get(k);
        },
        set(col, id, val) {
          staged.set(key(col, id), structuredClone(val));
        },
        delete(col, id) {
          staged.set(key(col, id), undefined);
        }
      };
      const result = await fn(txAdapter);
      for (const [k, v] of staged.entries()) {
        if (v === undefined) data.delete(k);
        else data.set(k, v);
      }
      return result;
    }
  };
}

function countApiFiles(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countApiFiles(full);
    else if (entry.isFile() && /\.(js|mjs|cjs|ts)$/i.test(entry.name)) count++;
  }
  return count;
}

const TEST_ENV = {
  SMTP_HOST: "smtp.gmail.com",
  SMTP_PORT: "465",
  SMTP_EMAIL: "wuas-sender@example.com",
  SMTP_PASSWORD: "super-secret-smtp-password",
  EMAIL_OTP_PEPPER: "test-pepper-value"
};

let passed = 0;
async function test(name, fn) {
  await fn();
  console.log(`PASS: ${name}`);
  passed++;
}

await test("resolveSmtpConfig handles 465 SSL and 587 STARTTLS", () => {
  const ssl = resolveSmtpConfig({ ...TEST_ENV, SMTP_PORT: "465" });
  assert.equal(ssl.configured, true);
  assert.equal(ssl.port, 465);
  assert.equal(ssl.secure, true);
  assert.equal(ssl.requireTLS, false);

  const starttls = resolveSmtpConfig({ ...TEST_ENV, SMTP_PORT: "587" });
  assert.equal(starttls.configured, true);
  assert.equal(starttls.port, 587);
  assert.equal(starttls.secure, false);
  assert.equal(starttls.requireTLS, true);

  const missing = resolveSmtpConfig({});
  assert.equal(missing.configured, false);
  assert.deepEqual(missing.missing, ["SMTP_HOST", "SMTP_EMAIL", "SMTP_PASSWORD"]);
});

await test("sendEmailOtp hashes OTP (never stores plaintext) and enforces cooldown", async () => {
  const store = createMemoryStore();
  let nowMs = 1_700_000_000_000;
  const sent = [];
  const logs = [];
  const svc = createEmailOtpService({
    store,
    env: TEST_ENV,
    now: () => nowMs,
    sendMail: async (payload) => sent.push(payload),
    findOrCreateUser: async (email) => ({ uid: `uid_${email}` }),
    createCustomToken: async (uid) => `token_${uid}`,
    logger: {
      info: (e, m) => logs.push({ e, m }),
      warn: (e, m) => logs.push({ e, m }),
      error: (e, m) => logs.push({ e, m })
    }
  });

  const badEmail = await svc.sendEmailOtp({ email: "not-an-email", ip: "1.2.3.4" });
  assert.equal(badEmail.http, 400);
  assert.equal(badEmail.error, "invalid_email");

  const ok = await svc.sendEmailOtp({ email: "  Reader@Example.COM ", ip: "1.2.3.4" });
  assert.equal(ok.http, 200);
  assert.equal(ok.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "reader@example.com");
  assert.match(sent[0].otp, /^\d{6}$/);

  const docs = store.listDocs("email_otps");
  assert.equal(docs.length, 1);
  const [, doc] = docs[0];
  assert.ok(doc.otpHash && doc.otpHash.length === 64);
  assert.equal(JSON.stringify(doc).includes(sent[0].otp), false, "Plaintext OTP must never be stored");
  assert.equal(JSON.stringify(logs).includes(sent[0].otp), false, "Plaintext OTP must never be logged");
  assert.equal(JSON.stringify(logs).includes(TEST_ENV.SMTP_PASSWORD), false, "SMTP password must never be logged");
  assert.equal(doc.expiresAtMs, nowMs + EMAIL_OTP_TTL_MS);

  // Cooldown active immediately after send
  const cooled = await svc.sendEmailOtp({ email: "reader@example.com", ip: "1.2.3.4" });
  assert.equal(cooled.http, 429);
  assert.equal(cooled.error, "cooldown_active");
  assert.ok(cooled.retryAfterSeconds > 0);
});

await test("sendEmailOtp rejects missing SMTP config without leaking details", async () => {
  const store = createMemoryStore();
  const svc = createEmailOtpService({
    store,
    env: {},
    sendMail: async () => { throw new Error("should not call"); }
  });
  const res = await svc.sendEmailOtp({ email: "reader@example.com", ip: "1.2.3.4" });
  assert.equal(res.http, 503);
  assert.equal(res.error, "smtp_not_configured");
});

await test("sendEmailOtp rolls back OTP doc when SMTP fails", async () => {
  const store = createMemoryStore();
  const svc = createEmailOtpService({
    store,
    env: TEST_ENV,
    sendMail: async () => {
      const err = new Error(`Auth failed for ${TEST_ENV.SMTP_PASSWORD}`);
      err.code = "EAUTH";
      throw err;
    },
    logger: { info() {}, warn() {}, error() {} }
  });
  const res = await svc.sendEmailOtp({ email: "reader@example.com", ip: "1.2.3.4" });
  assert.equal(res.http, 502);
  assert.equal(res.error, "email_send_failed");
  assert.equal(JSON.stringify(res).includes(TEST_ENV.SMTP_PASSWORD), false);
  assert.equal(store.listDocs("email_otps").length, 0);
});

await test("sendEmailOtp enforces per-email and per-IP rate limits", async () => {
  const store = createMemoryStore();
  let nowMs = 1_700_000_000_000;
  const svc = createEmailOtpService({
    store,
    env: TEST_ENV,
    now: () => nowMs,
    sendMail: async () => {},
    logger: { info() {}, warn() {}, error() {} }
  });

  for (let i = 0; i < EMAIL_OTP_RATE_LIMIT_EMAIL; i++) {
    const r = await svc.sendEmailOtp({ email: "spam@example.com", ip: "9.9.9.9" });
    assert.equal(r.http, 200);
    nowMs += EMAIL_OTP_COOLDOWN_MS + 1000;
  }
  const blockedEmail = await svc.sendEmailOtp({ email: "spam@example.com", ip: "9.9.9.9" });
  assert.equal(blockedEmail.http, 429);
  assert.equal(blockedEmail.error, "rate_limited");

  // Fill remaining IP quota using distinct emails
  for (let i = EMAIL_OTP_RATE_LIMIT_EMAIL; i < EMAIL_OTP_RATE_LIMIT_IP; i++) {
    const r = await svc.sendEmailOtp({ email: `u${i}@example.com`, ip: "9.9.9.9" });
    assert.equal(r.http, 200);
  }
  const blockedIp = await svc.sendEmailOtp({ email: "extra@example.com", ip: "9.9.9.9" });
  assert.equal(blockedIp.http, 429);
  assert.equal(blockedIp.error, "rate_limited");
});

await test("verifyEmailOtp checks expiry, attempt limit, and one-time customToken issuance", async () => {
  const store = createMemoryStore();
  let nowMs = 1_700_000_000_000;
  let lastOtp = "";
  const createdUsers = [];
  const svc = createEmailOtpService({
    store,
    env: TEST_ENV,
    now: () => nowMs,
    sendMail: async ({ otp }) => { lastOtp = otp; },
    findOrCreateUser: async (email) => {
      createdUsers.push(email);
      return { uid: "firebase-uid-123" };
    },
    createCustomToken: async (uid, claims) => `custom:${uid}:${claims.authMethod}`,
    logger: { info() {}, warn() {}, error() {} }
  });

  // Invalid format
  const badFmt = await svc.verifyEmailOtp({ email: "a@b.com", otp: "12a" });
  assert.equal(badFmt.http, 400);
  assert.equal(badFmt.error, "invalid_input");

  // Valid send + expire check
  await svc.sendEmailOtp({ email: "expire@example.com", ip: "1.1.1.1" });
  const expiredOtp = lastOtp;
  nowMs += EMAIL_OTP_TTL_MS + 1;
  const expiredRes = await svc.verifyEmailOtp({ email: "expire@example.com", otp: expiredOtp });
  assert.equal(expiredRes.http, 400);
  assert.equal(expiredRes.error, "otp_expired");
  assert.equal(store.listDocs("email_otps").length, 0);

  // Max attempts lockout
  await svc.sendEmailOtp({ email: "lock@example.com", ip: "2.2.2.2" });
  const validLockOtp = lastOtp;
  const wrongOtp = validLockOtp === "000000" ? "111111" : "000000";
  for (let i = 0; i < EMAIL_OTP_MAX_ATTEMPTS - 1; i++) {
    const r = await svc.verifyEmailOtp({ email: "lock@example.com", otp: wrongOtp });
    assert.equal(r.http, 400);
    assert.equal(r.error, "invalid_otp");
  }
  const locked = await svc.verifyEmailOtp({ email: "lock@example.com", otp: wrongOtp });
  assert.equal(locked.http, 429);
  assert.equal(locked.error, "too_many_attempts");
  assert.equal(store.listDocs("email_otps").length, 0);

  // Valid verification + one-time deletion (replay fails)
  await svc.sendEmailOtp({ email: "User@Example.com", ip: "3.3.3.3" });
  const goodOtp = lastOtp;
  const verified = await svc.verifyEmailOtp({ email: "user@example.com", otp: goodOtp });
  assert.equal(verified.http, 200);
  assert.equal(verified.ok, true);
  assert.equal(verified.uid, "firebase-uid-123");
  assert.equal(verified.customToken, "custom:firebase-uid-123:email_otp");
  assert.deepEqual(createdUsers, ["user@example.com"]);
  assert.equal(store.listDocs("email_otps").length, 0);

  const replay = await svc.verifyEmailOtp({ email: "user@example.com", otp: goodOtp });
  assert.equal(replay.http, 400);
  assert.equal(replay.error, "otp_not_found");
});

await test("consolidated /api/whatsapp routes send_email_otp and verify_email_otp with origin check", async () => {
  const store = createMemoryStore();
  let lastOtp = "";
  const emailSvc = createEmailOtpService({
    store,
    env: TEST_ENV,
    sendMail: async ({ otp }) => { lastOtp = otp; },
    findOrCreateUser: async () => ({ uid: "uid_route" }),
    createCustomToken: async (uid) => `ct_${uid}`,
    logger: { info() {}, warn() {}, error() {} }
  });

  const handler = createWhatsAppHandler({
    getEmailOtpService: () => emailSvc
  });

  // Cross-origin blocked
  const badOriginReq = new Request("https://wuas.vercel.app/api/whatsapp?action=send_email_otp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "host": "wuas.vercel.app",
      "origin": "https://evil.example.com"
    },
    body: JSON.stringify({ email: "reader@example.com" })
  });
  const badOriginRes = await handler.POST(badOriginReq);
  assert.equal(badOriginRes.status, 403);
  assert.equal(badOriginRes.headers.get("cache-control"), "no-store");

  // Send via query param action
  const sendReq = new Request("https://wuas.vercel.app/api/whatsapp?action=send_email_otp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "host": "wuas.vercel.app",
      "origin": "https://wuas.vercel.app",
      "x-real-ip": "203.0.113.5"
    },
    body: JSON.stringify({ email: "reader@example.com" })
  });
  const sendRes = await handler.POST(sendReq);
  assert.equal(sendRes.status, 200);
  const sendJson = await sendRes.json();
  assert.equal(sendJson.ok, true);
  assert.equal(sendRes.headers.get("cache-control"), "no-store");

  // Verify via JSON body action fallback (without ?action= query param)
  const verifyReq = new Request("https://wuas.vercel.app/api/whatsapp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "host": "wuas.vercel.app",
      "origin": "https://wuas.vercel.app"
    },
    body: JSON.stringify({ action: "verify_email_otp", email: "reader@example.com", otp: lastOtp })
  });
  const verifyRes = await handler.POST(verifyReq);
  assert.equal(verifyRes.status, 200);
  const verifyJson = await verifyRes.json();
  assert.equal(verifyJson.ok, true);
  assert.equal(verifyJson.customToken, "ct_uid_route");
});

await test("static security, env placeholders, UI wiring, and Vercel Hobby API count <= 12", () => {
  const apiCount = countApiFiles("api");
  assert.equal(apiCount, 12, `Expected exactly 12 API files, found ${apiCount}`);

  const rules = fs.readFileSync("firestore.rules", "utf8");
  assert.match(rules, /match\s+\/email_otps\/\{emailHash\}\s*\{[\s\S]*?allow\s+read,\s*write:\s*if\s+false;/);

  const envExample = fs.readFileSync(".env.example", "utf8");
  for (const key of ["SMTP_HOST=", "SMTP_PORT=", "SMTP_EMAIL=", "SMTP_PASSWORD="]) {
    assert.ok(envExample.includes(key), `Missing ${key} in .env.example`);
    assert.equal(envExample.includes(`VITE_${key}`), false, `${key} must never have VITE_ prefix`);
  }

  const emailUi = fs.readFileSync("js/email-otp-auth.js", "utf8");
  assert.ok(emailUi.includes("/api/whatsapp?action=send_email_otp"));
  assert.ok(emailUi.includes("/api/whatsapp?action=verify_email_otp"));
  assert.ok(emailUi.includes("Get OTP"));
  assert.ok(emailUi.includes("Verify &amp; Login"));

  const authUi = fs.readFileSync("js/auth-ui.js", "utf8");
  assert.ok(authUi.includes('data-auth-tab="email"'));
  assert.ok(authUi.includes("initEmailOtpAuthPanel"));

  const paywall = fs.readFileSync("js/paywall-service.js", "utf8");
  assert.ok(paywall.includes("prompt-email-signin-btn"));
  assert.ok(paywall.includes('openAuthModal("email")'));
});

console.log(`\nALL ${passed} EMAIL OTP TESTS PASSED`);
