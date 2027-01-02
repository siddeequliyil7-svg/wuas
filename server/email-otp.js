/**
 * WUAS — Free 6-Digit Email OTP Core Service (Nodemailer + Firestore Admin SDK)
 *
 * Pure, dependency-free core module testable with an in-memory store.
 * Never stores plaintext OTPs, and never logs or returns SMTP passwords or raw codes.
 */

import crypto from "node:crypto";

export const EMAIL_OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const EMAIL_OTP_COOLDOWN_MS = 45 * 1000; // 45 seconds between requests
export const EMAIL_OTP_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const EMAIL_OTP_RATE_LIMIT_EMAIL = 5;
export const EMAIL_OTP_RATE_LIMIT_IP = 15;
export const EMAIL_OTP_MAX_ATTEMPTS = 5;
export const EMAIL_OTP_VERIFICATION_METHOD = "email_otp";

const EMAIL_OTPS_COLLECTION = "email_otps";
const RATE_LIMITS_COLLECTION = "whatsapp_rate_limits"; // server-only deny-all collection reused for TTL IP limits

const IN_MEMORY_PEPPER = crypto.randomBytes(32).toString("hex");

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a ?? ""), "utf8");
  const bufB = Buffer.from(String(b ?? ""), "utf8");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function stripMatchingQuotes(value) {
  const s = String(value ?? "").trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function normalizeEmailAddress(raw) {
  const clean = String(raw ?? "").trim().toLowerCase().slice(0, 200);
  if (!clean) return "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return "";
  return clean;
}

export function maskEmailForLog(email) {
  const clean = String(email ?? "").trim();
  const at = clean.indexOf("@");
  if (at <= 0) return "***";
  return `${clean[0]}***${clean.slice(at)}`;
}

export function resolveEmailOtpPepper(env = process.env) {
  const explicit = stripMatchingQuotes(env?.EMAIL_OTP_PEPPER || env?.OTP_PEPPER || "");
  if (explicit) return explicit;
  const privateKey = stripMatchingQuotes(env?.FIREBASE_PRIVATE_KEY || "");
  if (privateKey) return sha256Hex(`wuas_pepper:${privateKey.slice(0, 128)}`);
  const smtpPass = stripMatchingQuotes(env?.SMTP_PASSWORD || "");
  if (smtpPass) return sha256Hex(`wuas_smtp_pepper:${smtpPass}`);
  return IN_MEMORY_PEPPER;
}

export function hashEmailKey(email, pepper) {
  return sha256Hex(`email_otp_key:${email}:${pepper}`);
}

export function hashOtpCode(emailHash, otp, pepper) {
  return sha256Hex(`email_otp_code:${emailHash}:${otp}:${pepper}`);
}

export function generateSixDigitOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

export function resolveSmtpConfig(env = process.env) {
  const host = stripMatchingQuotes(env?.SMTP_HOST || "");
  const portRaw = stripMatchingQuotes(env?.SMTP_PORT || "");
  const parsedPort = Number(portRaw);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 0;
  const user = stripMatchingQuotes(env?.SMTP_EMAIL || "");
  const pass = stripMatchingQuotes(env?.SMTP_PASSWORD || "").replace(/\s+/g, " ").trim();
  const effectivePort = port || 465;
  const secure = effectivePort === 465;

  const missing = [];
  if (!host) missing.push("SMTP_HOST");
  if (!user) missing.push("SMTP_EMAIL");
  if (!pass) missing.push("SMTP_PASSWORD");

  return {
    configured: missing.length === 0,
    missing,
    host,
    port: effectivePort,
    secure,
    requireTLS: effectivePort === 587,
    user,
    pass
  };
}

function readExpiresAtMs(doc) {
  if (!doc) return 0;
  if (Number.isFinite(doc.expiresAtMs)) return doc.expiresAtMs;
  if (typeof doc.expiresAt?.toMillis === "function") return doc.expiresAt.toMillis();
  if (doc.expiresAt instanceof Date) return doc.expiresAt.getTime();
  const parsed = Date.parse(String(doc.expiresAt || ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function readWindow(existing, nowMs, windowMs = EMAIL_OTP_RATE_WINDOW_MS) {
  if (!existing || !Number.isFinite(existing.windowResetAtMs) || nowMs >= existing.windowResetAtMs) {
    return { count: 0, windowResetAtMs: nowMs + windowMs };
  }
  return { count: Number(existing.sendCount ?? existing.count ?? 0), windowResetAtMs: existing.windowResetAtMs };
}

function makeDefaultLogger() {
  return {
    info: (...args) => console.log("[EMAIL-OTP]", ...args),
    warn: (...args) => console.warn("[EMAIL-OTP]", ...args),
    error: (...args) => console.error("[EMAIL-OTP]", ...args)
  };
}

export function createEmailOtpService({
  store,
  sendMail,
  findOrCreateUser,
  createCustomToken,
  env = process.env,
  now = () => Date.now(),
  logger = makeDefaultLogger()
} = {}) {
  if (!store || typeof store.tx !== "function") {
    throw new Error("createEmailOtpService requires a store with a tx() method.");
  }

  function log(level, event, meta = {}) {
    const fn = logger?.[level];
    if (typeof fn === "function") fn(event, meta);
  }

  async function sendEmailOtp({ email: rawEmail, ip = "unknown" } = {}) {
    const email = normalizeEmailAddress(rawEmail);
    if (!email) {
      return { http: 400, ok: false, error: "invalid_email", message: "Please enter a valid email address." };
    }

    const smtpCfg = resolveSmtpConfig(env);
    if (!smtpCfg.configured) {
      log("warn", "smtp_not_configured", { missing: smtpCfg.missing });
      return {
        http: 503,
        ok: false,
        error: "smtp_not_configured",
        message: "Email OTP service is temporarily unavailable. Please try another sign-in method."
      };
    }

    if (typeof sendMail !== "function") {
      return {
        http: 503,
        ok: false,
        error: "smtp_not_configured",
        message: "Email delivery transport is not available."
      };
    }

    const nowMs = now();
    const pepper = resolveEmailOtpPepper(env);
    const emailHash = hashEmailKey(email, pepper);
    const otp = generateSixDigitOtp();
    const otpHash = hashOtpCode(emailHash, otp, pepper);
    const ipHash = `email_ip_${sha256Hex(`email_ip:${String(ip || "unknown")}:${pepper}`).slice(0, 32)}`;

    const txResult = await store.tx(async (tx) => {
      const existingOtp = await tx.get(EMAIL_OTPS_COLLECTION, emailHash);
      const existingIp = await tx.get(RATE_LIMITS_COLLECTION, ipHash);

      const cooldownUntilMs = Number(existingOtp?.cooldownUntilMs || 0);
      if (cooldownUntilMs > nowMs) {
        return {
          blocked: "cooldown_active",
          retryAfterSeconds: Math.max(1, Math.ceil((cooldownUntilMs - nowMs) / 1000))
        };
      }

      const emailWindow = readWindow(existingOtp, nowMs);
      if (emailWindow.count >= EMAIL_OTP_RATE_LIMIT_EMAIL) {
        return {
          blocked: "rate_limited",
          retryAfterSeconds: Math.max(1, Math.ceil((emailWindow.windowResetAtMs - nowMs) / 1000))
        };
      }

      const ipWindow = readWindow(existingIp, nowMs);
      if (ipWindow.count >= EMAIL_OTP_RATE_LIMIT_IP) {
        return {
          blocked: "rate_limited",
          retryAfterSeconds: Math.max(1, Math.ceil((ipWindow.windowResetAtMs - nowMs) / 1000))
        };
      }

      const expiresAtMs = nowMs + EMAIL_OTP_TTL_MS;
      const nextEmailCount = emailWindow.count + 1;
      const nextIpCount = ipWindow.count + 1;

      tx.set(EMAIL_OTPS_COLLECTION, emailHash, {
        emailHash,
        otpHash,
        expiresAt: new Date(expiresAtMs),
        expiresAtMs,
        attempts: 0,
        createdAt: new Date(nowMs),
        createdAtMs: nowMs,
        sendCount: nextEmailCount,
        windowResetAtMs: emailWindow.windowResetAtMs,
        cooldownUntilMs: nowMs + EMAIL_OTP_COOLDOWN_MS
      });

      tx.set(RATE_LIMITS_COLLECTION, ipHash, {
        count: nextIpCount,
        windowResetAtMs: ipWindow.windowResetAtMs,
        expiresAt: new Date(ipWindow.windowResetAtMs)
      });

      return { blocked: null, expiresAtMs };
    });

    if (txResult.blocked) {
      return {
        http: 429,
        ok: false,
        error: txResult.blocked,
        retryAfterSeconds: txResult.retryAfterSeconds,
        message:
          txResult.blocked === "cooldown_active"
            ? `Please wait ${txResult.retryAfterSeconds}s before requesting another code.`
            : "Too many OTP requests. Please wait a few minutes and try again."
      };
    }

    try {
      await sendMail({
        to: email,
        otp,
        expiresMinutes: Math.round(EMAIL_OTP_TTL_MS / 60000),
        smtpCfg
      });
    } catch (err) {
      // Clear active OTP doc on delivery failure so the user isn't locked out by cooldown
      try {
        await store.tx(async (tx) => {
          if (typeof tx.delete === "function") {
            tx.delete(EMAIL_OTPS_COLLECTION, emailHash);
          } else {
            tx.set(EMAIL_OTPS_COLLECTION, emailHash, {
              emailHash,
              otpHash: "",
              expiresAtMs: 0,
              attempts: 0,
              cooldownUntilMs: 0,
              sendCount: 0,
              windowResetAtMs: nowMs
            });
          }
        });
      } catch (_) {}

      log("error", "smtp_send_failed", {
        email: maskEmailForLog(email),
        code: String(err?.code || err?.responseCode || "UNKNOWN")
      });

      return {
        http: 502,
        ok: false,
        error: "email_send_failed",
        message: "Could not send verification email right now. Please try again shortly."
      };
    }

    log("info", "otp_sent", { email: maskEmailForLog(email) });
    return {
      http: 200,
      ok: true,
      cooldownSeconds: Math.round(EMAIL_OTP_COOLDOWN_MS / 1000),
      expiresInSeconds: Math.round(EMAIL_OTP_TTL_MS / 1000)
    };
  }

  async function verifyEmailOtp({ email: rawEmail, otp: rawOtp } = {}) {
    const email = normalizeEmailAddress(rawEmail);
    const otp = String(rawOtp ?? "").trim();

    if (!email || !/^\d{6}$/.test(otp)) {
      return {
        http: 400,
        ok: false,
        error: "invalid_input",
        message: "Please enter a valid email address and 6-digit code."
      };
    }

    const nowMs = now();
    const pepper = resolveEmailOtpPepper(env);
    const emailHash = hashEmailKey(email, pepper);
    const expectedOtpHash = hashOtpCode(emailHash, otp, pepper);

    const check = await store.tx(async (tx) => {
      const record = await tx.get(EMAIL_OTPS_COLLECTION, emailHash);
      if (!record || !record.otpHash) {
        return { ok: false, http: 400, error: "otp_not_found", message: "No active code found. Please request a new OTP." };
      }

      const expiresAtMs = readExpiresAtMs(record);
      if (!expiresAtMs || nowMs >= expiresAtMs) {
        if (typeof tx.delete === "function") tx.delete(EMAIL_OTPS_COLLECTION, emailHash);
        else tx.set(EMAIL_OTPS_COLLECTION, emailHash, { emailHash, otpHash: "", expiresAtMs: 0, attempts: 0 });
        return { ok: false, http: 400, error: "otp_expired", message: "This verification code has expired. Please request a new OTP." };
      }

      const currentAttempts = Number(record.attempts || 0);
      if (currentAttempts >= EMAIL_OTP_MAX_ATTEMPTS) {
        if (typeof tx.delete === "function") tx.delete(EMAIL_OTPS_COLLECTION, emailHash);
        else tx.set(EMAIL_OTPS_COLLECTION, emailHash, { emailHash, otpHash: "", expiresAtMs: 0, attempts: currentAttempts });
        return {
          ok: false,
          http: 429,
          error: "too_many_attempts",
          message: "Maximum verification attempts reached. Please request a new OTP."
        };
      }

      if (!safeEqualHex(expectedOtpHash, record.otpHash)) {
        const nextAttempts = currentAttempts + 1;
        if (nextAttempts >= EMAIL_OTP_MAX_ATTEMPTS) {
          if (typeof tx.delete === "function") tx.delete(EMAIL_OTPS_COLLECTION, emailHash);
          else tx.set(EMAIL_OTPS_COLLECTION, emailHash, { ...record, otpHash: "", attempts: nextAttempts });
          return {
            ok: false,
            http: 429,
            error: "too_many_attempts",
            attemptsRemaining: 0,
            message: "Maximum verification attempts reached. Please request a new OTP."
          };
        }
        tx.set(EMAIL_OTPS_COLLECTION, emailHash, {
          ...record,
          attempts: nextAttempts
        });
        return {
          ok: false,
          http: 400,
          error: "invalid_otp",
          attemptsRemaining: Math.max(0, EMAIL_OTP_MAX_ATTEMPTS - nextAttempts),
          message: "Invalid verification code. Please try again."
        };
      }

      // Match — immediately consume & delete OTP record so it cannot be replayed
      if (typeof tx.delete === "function") {
        tx.delete(EMAIL_OTPS_COLLECTION, emailHash);
      } else {
        tx.set(EMAIL_OTPS_COLLECTION, emailHash, {
          emailHash,
          otpHash: "",
          expiresAtMs: 0,
          attempts: 0
        });
      }
      return { ok: true };
    });

    if (!check.ok) {
      return check;
    }

    if (typeof findOrCreateUser !== "function" || typeof createCustomToken !== "function") {
      return {
        http: 503,
        ok: false,
        error: "auth_not_configured",
        message: "Authentication service is temporarily unavailable."
      };
    }

    const userRecord = await findOrCreateUser(email);
    const customToken = await createCustomToken(userRecord.uid, {
      authMethod: EMAIL_OTP_VERIFICATION_METHOD,
      emailVerified: true
    });

    log("info", "otp_verified", { email: maskEmailForLog(email) });
    return {
      http: 200,
      ok: true,
      customToken,
      uid: userRecord.uid,
      email
    };
  }

  return { sendEmailOtp, verifyEmailOtp };
}
