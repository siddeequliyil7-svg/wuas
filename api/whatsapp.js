import crypto from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { customToken, emailOtpService, service } from "../server/firebase.js";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

function isAllowedOrigin(req) {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0].trim();
  if (!host) return true;
  try {
    return new URL(origin).host === host;
  } catch (_) {
    return false;
  }
}

function parseRequestUrl(req) {
  return new URL(req.url, "https://nuqtha.vercel.app");
}

function resolveClientIp(req) {
  return req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}

function resolveAction(req, url) {
  const queryAction = (url.searchParams.get("action") || "").trim().toLowerCase();
  if (queryAction) return queryAction;
  if (url.searchParams.has("hub.mode")) return "webhook";

  const pathLower = url.pathname.toLowerCase();
  if (pathLower.endsWith("/webhook/whatsapp") || pathLower.endsWith("/webhook")) return "webhook";
  if (pathLower.endsWith("/start")) return "start";
  if (pathLower.endsWith("/status")) return "status";
  if (pathLower.endsWith("/complete")) return "complete";

  if (req.headers.has("x-hub-signature-256")) return "webhook";
  return "";
}

export function createWhatsAppHandler({
  getService = service,
  getEmailOtpService = emailOtpService,
  createCustomToken = customToken,
  parsePhone = parsePhoneNumberFromString
} = {}) {
  async function handleGet(req) {
    const url = parseRequestUrl(req);
    const action = resolveAction(req, url);

    if (action === "webhook") {
      const r = getService().handshake(url.searchParams);
      return new Response(r.body ?? "", {
        status: r.http,
        headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS }
      });
    }

    if (action === "status") {
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const { http, ...data } = await getService().status(token);
      return Response.json(data, { status: http, headers: { ...NO_STORE_HEADERS } });
    }

    return Response.json({ error: "not_found" }, { status: 404, headers: { ...NO_STORE_HEADERS } });
  }

  async function handlePost(req) {
    const url = parseRequestUrl(req);
    let action = resolveAction(req, url);

    if (action === "webhook") {
      const rawBody = Buffer.from(await req.arrayBuffer());
      const r = await getService().webhook(rawBody, req.headers.get("x-hub-signature-256"));
      return new Response(null, { status: r.http });
    }

    if (action === "complete") {
      if (!isAllowedOrigin(req)) {
        return Response.json({ error: "origin_mismatch" }, { status: 403, headers: { ...NO_STORE_HEADERS } });
      }
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const sid = /(?:^|; )wa_sid=([a-f0-9]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
      const { http, uid, ...data } = await getService().complete(token, sid);
      if (uid) data.firebaseToken = await createCustomToken(uid);
      const headers = { ...NO_STORE_HEADERS };
      if (http === 200) {
        headers["Set-Cookie"] = "wa_sid=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/whatsapp; Max-Age=0";
      }
      return Response.json(data, { status: http, headers });
    }

    const b = await req.json().catch(() => null);
    if (!action) {
      action = String(b?.action ?? "").trim().toLowerCase();
    }

    if (action === "start") {
      const phone = parsePhone(String(b?.phone ?? ""), b?.country);
      if (!phone?.isValid()) {
        return Response.json({ error: "invalid_phone" }, { status: 400, headers: { ...NO_STORE_HEADERS } });
      }
      const sessionId = crypto.randomBytes(32).toString("hex");
      const { http, ...data } = await getService().start({
        email: b?.email,
        name: b?.name,
        phoneE164: phone.number,
        ip: resolveClientIp(req),
        sessionId
      });
      const headers = { ...NO_STORE_HEADERS };
      if (http === 200) {
        headers["Set-Cookie"] = `wa_sid=${sessionId}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/whatsapp; Max-Age=600`;
      }
      return Response.json(data, { status: http, headers });
    }

    if (action === "send_email_otp") {
      if (!isAllowedOrigin(req)) {
        return Response.json({ ok: false, error: "origin_mismatch" }, { status: 403, headers: { ...NO_STORE_HEADERS } });
      }
      const { http, ...data } = await getEmailOtpService().sendEmailOtp({
        email: b?.email,
        ip: resolveClientIp(req)
      });
      return Response.json(data, { status: http, headers: { ...NO_STORE_HEADERS } });
    }

    if (action === "verify_email_otp") {
      if (!isAllowedOrigin(req)) {
        return Response.json({ ok: false, error: "origin_mismatch" }, { status: 403, headers: { ...NO_STORE_HEADERS } });
      }
      const { http, ...data } = await getEmailOtpService().verifyEmailOtp({
        email: b?.email,
        otp: b?.otp
      });
      return Response.json(data, { status: http, headers: { ...NO_STORE_HEADERS } });
    }

    return Response.json({ error: "not_found" }, { status: 404, headers: { ...NO_STORE_HEADERS } });
  }

  return { GET: handleGet, POST: handlePost };
}

const defaultHandlers = createWhatsAppHandler();

export async function GET(req) {
  return defaultHandlers.GET(req);
}

export async function POST(req) {
  return defaultHandlers.POST(req);
}
