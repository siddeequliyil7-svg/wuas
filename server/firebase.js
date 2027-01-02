/**
 * WUAS — Server-only Firebase Admin SDK bridge for WhatsApp Reverse OTP
 * Reads service account credentials exclusively from server environment variables.
 */

import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { createService, WHATSAPP_VERIFICATION_METHOD } from "./core.js";

let cachedApp = null;
let cachedService = null;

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
