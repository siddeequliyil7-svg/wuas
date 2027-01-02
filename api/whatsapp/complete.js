import { service, customToken } from "../../server/firebase.js";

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

export async function POST(req) {
  if (!isAllowedOrigin(req)) {
    return Response.json({ error: "origin_mismatch" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const sid = /(?:^|; )wa_sid=([a-f0-9]+)/.exec(req.headers.get("cookie") ?? "")?.[1];
  const { http, uid, ...data } = await service().complete(token, sid);
  if (uid) data.firebaseToken = await customToken(uid);
  const headers = { "Cache-Control": "no-store" };
  if (http === 200) {
    headers["Set-Cookie"] = "wa_sid=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/whatsapp; Max-Age=0";
  }
  return Response.json(data, { status: http, headers });
}
