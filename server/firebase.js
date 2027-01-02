/**
 * WUAS — Server-only Firebase Admin SDK bridge for WhatsApp Reverse OTP
 * Reads service account credentials exclusively from server environment variables.
 */

import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import nodemailer from "nodemailer";
import { createService, WHATSAPP_VERIFICATION_METHOD } from "./core.js";
import { createEmailOtpService, EMAIL_OTP_VERIFICATION_METHOD } from "./email-otp.js";

let cachedApp = null;
let cachedService = null;
let cachedEmailOtpService = null;

function readEnv(name) {
  return String(process.env[name] ?? "").trim();
}

function getAdminCredential() {
  const rawJson = readEnv("FIREBASE_SERVICE_ACCOUNT_JSON");
  if (rawJson) {
    const parsed = JSON.parse(rawJson);
    if (parsed.private_key && typeof parsed.private_key === "string") {
      parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    }
    return cert(parsed);
  }

  const projectId = readEnv("FIREBASE_PROJECT_ID");
  const clientEmail = readEnv("FIREBASE_CLIENT_EMAIL");
  const privateKey = readEnv("FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n");

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error("Missing Firebase Admin credentials (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY).");
  }

  return cert({ projectId, clientEmail, privateKey });
}

export function getFirebaseAdminApp() {
  if (cachedApp) return cachedApp;
  const existing = getApps();
  if (existing.length > 0) {
    cachedApp = existing[0];
    return cachedApp;
  }

  const projectId = readEnv("FIREBASE_PROJECT_ID") || undefined;
  cachedApp = initializeApp({
    credential: getAdminCredential(),
    ...(projectId ? { projectId } : {})
  });
  return cachedApp;
}

export function createFirestoreStore(db = getFirestore(getFirebaseAdminApp())) {
  return {
    tx: (fn) =>
      db.runTransaction(async (transaction) => {
        const reads = new Map();
        const txAdapter = {
          async get(collectionName, id) {
            const key = `${collectionName}/${id}`;
            if (reads.has(key)) return reads.get(key);
            const ref = db.collection(collectionName).doc(id);
            const snap = await transaction.get(ref);
            const data = snap.exists ? snap.data() : undefined;
            reads.set(key, data);
            return data;
          },
          set(collectionName, id, data) {
            const ref = db.collection(collectionName).doc(id);
            reads.set(`${collectionName}/${id}`, data);
            transaction.set(ref, data);
          },
          delete(collectionName, id) {
            const ref = db.collection(collectionName).doc(id);
            reads.set(`${collectionName}/${id}`, undefined);
            transaction.delete(ref);
          }
        };
        return fn(txAdapter);
      })
  };
}

export function service() {
  if (!cachedService) {
    cachedService = createService({
      store: createFirestoreStore(),
      env: process.env
    });
  }
  return cachedService;
}

export async function customToken(uid, extraClaims = {}) {
  const auth = getAuth(getFirebaseAdminApp());
  return auth.createCustomToken(uid, {
    authMethod: WHATSAPP_VERIFICATION_METHOD,
    phoneVerified: true,
    ...extraClaims
  });
}

export async function findOrCreateAuthUserByEmail(email) {
  const auth = getAuth(getFirebaseAdminApp());
  try {
    const existing = await auth.getUserByEmail(email);
    if (!existing.emailVerified) {
      await auth.updateUser(existing.uid, { emailVerified: true }).catch(() => {});
    }
    return existing;
  } catch (err) {
    if (err?.code === "auth/user-not-found") {
      return auth.createUser({
        email,
        emailVerified: true
      });
    }
    throw err;
  }
}

export async function emailOtpCustomToken(uid, extraClaims = {}) {
  const auth = getAuth(getFirebaseAdminApp());
  return auth.createCustomToken(uid, {
    authMethod: EMAIL_OTP_VERIFICATION_METHOD,
    emailVerified: true,
    ...extraClaims
  });
}

async function sendOtpEmailViaSmtp({ to, otp, expiresMinutes, smtpCfg }) {
  const transporter = nodemailer.createTransport({
    host: smtpCfg.host,
    port: smtpCfg.port,
    secure: smtpCfg.secure,
    ...(smtpCfg.requireTLS ? { requireTLS: true } : {}),
    auth: {
      user: smtpCfg.user,
      pass: smtpCfg.pass
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 12000
  });

  await transporter.sendMail({
    from: `"WUAS" <${smtpCfg.user}>`,
    to,
    subject: "Your WUAS Verification Code",
    text: `Your WUAS verification code is ${otp}. It expires in ${expiresMinutes} minutes. If you did not request this code, you can ignore this email.`,
    html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:440px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;font-size:20px;color:#0B6E8A;">WUAS Sign-In Verification</h2>
      <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#475569;">Enter this 6-digit code to finish signing in. This code expires in <strong>${expiresMinutes} minutes</strong>.</p>
      <div style="margin:0 0 18px;padding:16px;border-radius:12px;background:#f1f5f9;text-align:center;font-size:32px;font-weight:800;letter-spacing:8px;color:#0f172a;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${otp}</div>
      <p style="margin:0;font-size:12px;color:#64748b;">If you did not request this code, you can safely ignore this message.</p>
    </div>`
  });
}

export function emailOtpService() {
  if (!cachedEmailOtpService) {
    cachedEmailOtpService = createEmailOtpService({
      store: createFirestoreStore(),
      sendMail: sendOtpEmailViaSmtp,
      findOrCreateUser: findOrCreateAuthUserByEmail,
      createCustomToken: emailOtpCustomToken,
      env: process.env
    });
  }
  return cachedEmailOtpService;
}
