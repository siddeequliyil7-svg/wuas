/**
 * WUAS — WhatsApp Business Cloud API Reverse OTP Core Service
 *
 * Pure, dependency-free Node module (testable with an in-memory store).
 * Keeps secrets, raw phone numbers, emails, tokens, and codes out of logs.
 */

import crypto from "node:crypto";

export const CHALLENGE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const MESSAGE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const RATE_LIMIT_PHONE = 5;
export const DEFAULT_RATE_LIMIT_IP = 20;

export const WHATSAPP_VERIFICATION_METHOD = "whatsapp_reverse_otp";
export const WA_CODE_PREFIX = "WUAS-";

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function safeEqualText(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function maskPhoneNumber(phone) {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length <= 4) return "***";
  return `***${digits.slice(-4)}`;
}

export function maskEmail(email) {
  const clean = String(email ?? "").trim();
  const at = clean.indexOf("@");
  if (at <= 0) return "***";
  return `${clean[0]}***${clean.slice(at)}`;
}

function sanitizePlainName(raw) {
  return String(raw ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function normalizeEmail(raw) {
  const clean = String(raw ?? "").trim().toLowerCase().slice(0, 200);
  if (!clean) return "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return "";
  return clean;
}

function normalizeDigits(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const str = String(raw).trim();
  if (!/^\+?\d{6,16}$/.test(str)) return "";
  return str.replace(/\D/g, "");
}

function extractVerificationCode(bodyText) {
  if (typeof bodyText !== "string") return "";
  const match = bodyText.match(/WUAS-([A-F0-9]{12})/i);
  if (!match) return "";
  return `${WA_CODE_PREFIX}${match[1].toUpperCase()}`;
}

function parseBoolEnv(val) {
  return String(val ?? "").trim().toLowerCase() === "true";
}

function makeChallengeId(statusToken) {
  return sha256Hex(`wa_ch:${statusToken}`);
}

function makeCodePointerId(code) {
  return `code_${sha256Hex(`wa_code:${String(code).toUpperCase()}`)}`;
}

function makePhoneUid(phoneE164) {
  return `wa_${sha256Hex(`wa_uid:${phoneE164}`).slice(0, 28)}`;
}

function makeDefaultLogger() {
  return {
    info: (...args) => console.log("[WA-OTP]", ...args),
    warn: (...args) => console.warn("[WA-OTP]", ...args),
    error: (...args) => console.error("[WA-OTP]", ...args)
  };
}

function readWindowCount(existing, nowMs) {
  if (!existing || !Number.isFinite(existing.resetAtMs) || nowMs >= existing.resetAtMs) {
    return { count: 0, resetAtMs: nowMs + RATE_WINDOW_MS };
  }
  return { count: Number(existing.count || 0), resetAtMs: existing.resetAtMs };
}

export function createService({
  store,
  env = process.env,
  now = () => Date.now(),
  logger = makeDefaultLogger()
} = {}) {
  if (!store || typeof store.tx !== "function") {
    throw new Error("createService requires a store with a tx() method.");
  }

  function logEvent(level, event, meta = {}) {
    const fn = logger?.[level];
    if (typeof fn === "function") {
      fn(event, meta);
    }
  }

  function handshake(searchParams) {
    const mode = String(searchParams?.get?.("hub.mode") ?? "");
    const verifyToken = String(searchParams?.get?.("hub.verify_token") ?? "");
    const challenge = String(searchParams?.get?.("hub.challenge") ?? "");
    const expectedToken = String(env.WA_VERIFY_TOKEN ?? "").trim();

    if (!expectedToken) {
      logEvent("warn", "webhook_handshake_unconfigured");
      return { http: 503, body: "Webhook verify token not configured" };
    }

    if (mode === "subscribe" && safeEqualText(verifyToken, expectedToken)) {
      logEvent("info", "webhook_handshake_ok");
      return { http: 200, body: challenge };
    }

    logEvent("warn", "webhook_handshake_rejected");
    return { http: 403, body: "Forbidden" };
  }

  async function start({ email, name, phoneE164, ip = "unknown", sessionId } = {}) {
    const nowMs = now();
    const businessDigits = String(env.WA_BUSINESS_NUMBER ?? "").replace(/\D/g, "");
    if (!businessDigits || businessDigits.length < 7) {
      return { http: 503, error: "whatsapp_not_configured" };
    }

    const cleanEmail = normalizeEmail(email);
    if (!cleanEmail) {
      return { http: 400, error: "invalid_email" };
    }

    const cleanName = sanitizePlainName(name);
    if (!cleanName) {
      return { http: 400, error: "invalid_name" };
    }

    const cleanPhoneE164 = String(phoneE164 ?? "").trim();
    if (!/^\+[1-9]\d{6,14}$/.test(cleanPhoneE164)) {
      return { http: 400, error: "invalid_phone" };
    }

    const cleanSessionId = String(sessionId ?? "").trim();
    if (!cleanSessionId || cleanSessionId.length < 3) {
      return { http: 400, error: "invalid_session" };
    }

    const phoneDigits = cleanPhoneE164.slice(1);
    const ipLimit = Math.max(1, Number.parseInt(String(env.RATE_LIMIT_IP ?? DEFAULT_RATE_LIMIT_IP), 10) || DEFAULT_RATE_LIMIT_IP);
    const phoneRateKey = `phone_${sha256Hex(`rl_p:${cleanPhoneE164}`)}`;
    const ipRateKey = `ip_${sha256Hex(`rl_ip:${String(ip || "unknown")}`)}`;

    const code = `${WA_CODE_PREFIX}${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    const statusToken = crypto.randomBytes(32).toString("hex");
    const challengeId = makeChallengeId(statusToken);
    const codePointerId = makeCodePointerId(code);
    const sessionIdHash = sha256Hex(`wa_sid:${cleanSessionId}`);
    const phoneUid = makePhoneUid(cleanPhoneE164);
    const expiresAtMs = nowMs + CHALLENGE_TTL_MS;
    const expiresAt = new Date(expiresAtMs);

    const txResult = await store.tx(async (tx) => {
      const phoneRl = readWindowCount(await tx.get("whatsapp_rate_limits", phoneRateKey), nowMs);
      const ipRl = readWindowCount(await tx.get("whatsapp_rate_limits", ipRateKey), nowMs);

      if (phoneRl.count >= RATE_LIMIT_PHONE || ipRl.count >= ipLimit) {
        return { limited: true, retryAfterMs: Math.max(phoneRl.resetAtMs, ipRl.resetAtMs) - nowMs };
      }

      tx.set("whatsapp_rate_limits", phoneRateKey, {
        count: phoneRl.count + 1,
        resetAtMs: phoneRl.resetAtMs,
        expiresAt: new Date(phoneRl.resetAtMs)
      });

      tx.set("whatsapp_rate_limits", ipRateKey, {
        count: ipRl.count + 1,
        resetAtMs: ipRl.resetAtMs,
        expiresAt: new Date(ipRl.resetAtMs)
      });

      tx.set("whatsapp_challenges", challengeId, {
        state: "pending",
        codeHash: sha256Hex(`wa_code:${code}`),
        sessionIdHash,
        phoneUid,
        phoneE164: cleanPhoneE164,
        phoneDigits,
        email: cleanEmail,
        name: cleanName,
        verificationMethod: WHATSAPP_VERIFICATION_METHOD,
        createdAtMs: nowMs,
        expiresAtMs,
        expiresAt
      });

      tx.set("whatsapp_challenges", codePointerId, {
        challengeId,
        expiresAtMs,
        expiresAt
      });

      return { limited: false };
    });

    if (txResult.limited) {
      logEvent("warn", "start_rate_limited", {
        phone: maskPhoneNumber(cleanPhoneE164),
        retryAfterSec: Math.max(1, Math.ceil((txResult.retryAfterMs || RATE_WINDOW_MS) / 1000))
      });
      return {
        http: 429,
        error: "rate_limited",
        retryAfterSec: Math.max(1, Math.ceil((txResult.retryAfterMs || RATE_WINDOW_MS) / 1000))
      };
    }

    const messageText = `WUAS verification code: ${code}`;
    const waUrl = `https://wa.me/${businessDigits}?text=${encodeURIComponent(messageText)}`;

    logEvent("info", "start_challenge_created", {
      phone: maskPhoneNumber(cleanPhoneE164),
      email: maskEmail(cleanEmail),
      expiresAtMs
    });

    return {
      http: 200,
      waUrl,
      statusToken,
      code,
      expiresAt: expiresAtMs
    };
  }

  async function status(statusToken) {
    const token = String(statusToken ?? "").trim();
    if (!token) {
      return { http: 401, error: "unauthorized" };
    }

    const nowMs = now();
    const challengeId = makeChallengeId(token);

    return store.tx(async (tx) => {
      const ch = await tx.get("whatsapp_challenges", challengeId);
      if (!ch || !ch.state) {
        return { http: 401, error: "unauthorized" };
      }

      if (ch.state === "consumed" || nowMs > Number(ch.expiresAtMs || 0)) {
        return { http: 200, status: "expired", expiresAt: Number(ch.expiresAtMs || 0) };
      }

      if (ch.state === "verified") {
        return { http: 200, status: "verified", expiresAt: Number(ch.expiresAtMs || 0) };
      }

      if (ch.state === "support") {
        return { http: 200, status: "support", expiresAt: Number(ch.expiresAtMs || 0) };
      }

      return { http: 200, status: "pending", expiresAt: Number(ch.expiresAtMs || 0) };
    });
  }

  async function webhook(rawBuffer, sigHeader) {
    const appSecret = String(env.META_APP_SECRET ?? "").trim();
    if (!appSecret) {
      logEvent("warn", "webhook_missing_secret");
      return { http: 503 };
    }

    const bodyBuf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer ?? "");
    const expectedSig = "sha256=" + crypto.createHmac("sha256", appSecret).update(bodyBuf).digest("hex");
    if (!safeEqualText(sigHeader, expectedSig)) {
      logEvent("warn", "webhook_bad_signature");
      return { http: 403 };
    }

    let payload;
    try {
      payload = JSON.parse(bodyBuf.toString("utf8"));
    } catch (_) {
      logEvent("warn", "webhook_invalid_json");
      return { http: 400 };
    }

    const expectedWabaId = String(env.WA_BUSINESS_ACCOUNT_ID ?? "").trim();
    const expectedPhoneId = String(env.WA_PHONE_NUMBER_ID ?? "").trim();
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    const nowMs = now();
    const msgExpiresAtMs = nowMs + MESSAGE_TTL_MS;

    for (const entry of entries) {
      if (expectedWabaId && String(entry?.id ?? "") !== expectedWabaId) {
        logEvent("info", "webhook_entry_waba_mismatch");
        continue;
      }

      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        const value = change?.value || {};
        const phoneNumberId = String(value?.metadata?.phone_number_id ?? "");
        if (expectedPhoneId && phoneNumberId !== expectedPhoneId) {
          logEvent("info", "webhook_phone_id_mismatch");
          continue;
        }

        const messages = Array.isArray(value?.messages) ? value.messages : [];
        for (const msg of messages) {
          const msgId = String(msg?.id ?? "").trim();
          if (!msgId) continue;

          const msgHash = sha256Hex(`wa_msg:${msgId}`);
          const senderDigits = normalizeDigits(msg?.from);
          const textBody = msg?.type === "text" ? String(msg?.text?.body ?? "") : "";
          const code = extractVerificationCode(textBody);

          await store.tx(async (tx) => {
            const seen = await tx.get("whatsapp_messages", msgHash);
            if (seen) return;

            let outcome = "ignored";
            if (!senderDigits) {
              outcome = "sender_missing_or_hidden";
            } else if (!code) {
              outcome = "no_code";
            } else {
              const pointer = await tx.get("whatsapp_challenges", makeCodePointerId(code));
              if (!pointer?.challengeId) {
                outcome = "unknown_code";
              } else {
                const ch = await tx.get("whatsapp_challenges", pointer.challengeId);
                if (!ch) {
                  outcome = "challenge_missing";
                } else if (ch.state !== "pending") {
                  outcome = `challenge_${ch.state}`;
                } else if (nowMs > Number(ch.expiresAtMs || 0)) {
                  outcome = "challenge_expired";
                } else if (!safeEqualText(senderDigits, ch.phoneDigits)) {
                  outcome = "sender_mismatch";
                } else {
                  tx.set("whatsapp_challenges", pointer.challengeId, {
                    ...ch,
                    state: "verified",
                    verifiedAtMs: nowMs,
                    messageIdHash: msgHash
                  });
                  outcome = "verified";
                }
              }
            }

            tx.set("whatsapp_messages", msgHash, {
              outcome,
              senderMasked: senderDigits ? maskPhoneNumber(senderDigits) : "hidden",
              receivedAtMs: nowMs,
              expiresAtMs: msgExpiresAtMs,
              expiresAt: new Date(msgExpiresAtMs)
            });

            logEvent("info", "webhook_message_processed", {
              msgHash: msgHash.slice(0, 12),
              sender: senderDigits ? maskPhoneNumber(senderDigits) : "hidden",
              outcome
            });
          });
        }
      }
    }

    return { http: 200 };
  }

  async function complete(statusToken, sessionId) {
    const token = String(statusToken ?? "").trim();
    if (!token) {
      return { http: 401, error: "unauthorized" };
    }

    const cleanSessionId = String(sessionId ?? "").trim();
    if (!cleanSessionId) {
      return { http: 401, error: "session_mismatch" };
    }

    const challengeId = makeChallengeId(token);
    const providedSessionHash = sha256Hex(`wa_sid:${cleanSessionId}`);
    const allowExistingLogin = parseBoolEnv(env.ALLOW_WHATSAPP_LOGIN);
    const nowMs = now();

    const result = await store.tx(async (tx) => {
      const ch = await tx.get("whatsapp_challenges", challengeId);
      if (!ch || !ch.state) {
        return { http: 401, error: "unauthorized" };
      }

      if (!safeEqualText(providedSessionHash, ch.sessionIdHash)) {
        return { http: 401, error: "session_mismatch" };
      }

      if (ch.state === "consumed") {
        return { http: 409, error: "already_consumed" };
      }

      if (nowMs > Number(ch.expiresAtMs || 0)) {
        return { http: 410, error: "expired" };
      }

      if (ch.state !== "verified") {
        return { http: 409, error: "not_verified" };
      }

      const existingUser = await tx.get("users", ch.phoneUid);
      if (existingUser && !allowExistingLogin) {
        tx.set("whatsapp_challenges", challengeId, {
          ...ch,
          state: "support",
          supportReason: "existing_account_login_disabled",
          updatedAtMs: nowMs
        });
        return { http: 403, error: "existing_account_login_disabled", status: "support" };
      }

      const nowDate = new Date(nowMs);
      if (existingUser) {
        tx.set("users", ch.phoneUid, {
          ...existingUser,
          uid: ch.phoneUid,
          phoneNumber: ch.phoneE164,
          phoneVerified: true,
          provider: existingUser.provider || WHATSAPP_VERIFICATION_METHOD,
          providerId: existingUser.providerId || WHATSAPP_VERIFICATION_METHOD,
          verificationMethod: WHATSAPP_VERIFICATION_METHOD,
          verificationStatus: "verified",
          whatsappVerifiedAt: nowDate,
          lastLoginAt: nowDate,
          updatedAt: nowDate,
          loginCount: Number(existingUser.loginCount || 0) + 1
        });
      } else {
        tx.set("users", ch.phoneUid, {
          uid: ch.phoneUid,
          name: ch.name,
          displayName: ch.name,
          email: ch.email,
          emailVerified: false,
          phoneNumber: ch.phoneE164,
          phoneVerified: true,
          provider: WHATSAPP_VERIFICATION_METHOD,
          providerId: WHATSAPP_VERIFICATION_METHOD,
          verificationMethod: WHATSAPP_VERIFICATION_METHOD,
          verificationStatus: "verified",
          role: "reader",
          loginCount: 1,
          createdAt: nowDate,
          lastLoginAt: nowDate,
          whatsappVerifiedAt: nowDate,
          updatedAt: nowDate
        });
      }

      tx.set("whatsapp_challenges", challengeId, {
        ...ch,
        state: "consumed",
        consumedAtMs: nowMs
      });

      return {
        http: 200,
        uid: ch.phoneUid,
        status: "completed",
        verificationMethod: WHATSAPP_VERIFICATION_METHOD,
        existingAccount: Boolean(existingUser),
        name: ch.name,
        email: ch.email,
        phoneMasked: maskPhoneNumber(ch.phoneE164)
      };
    });

    logEvent(result.http === 200 ? "info" : "warn", "complete_attempt", {
      http: result.http,
      error: result.error || null,
      existingAccount: Boolean(result.existingAccount)
    });

    return result;
  }

  return {
    handshake,
    start,
    status,
    webhook,
    complete
  };
}
