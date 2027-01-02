import crypto from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { service } from "../../server/firebase.js";

export async function POST(req) {
  const b = await req.json().catch(() => null);
  const phone = parsePhoneNumberFromString(String(b?.phone ?? ""), b?.country);
  if (!phone?.isValid()) {
    return Response.json({ error: "invalid_phone" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const sessionId = crypto.randomBytes(32).toString("hex");
  const { http, ...data } = await service().start({
    email: b?.email,
    name: b?.name,
    phoneE164: phone.number,
    ip: req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown",
    sessionId
  });
  const headers = { "Cache-Control": "no-store" };
  if (http === 200) {
    headers["Set-Cookie"] = `wa_sid=${sessionId}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api/whatsapp; Max-Age=600`;
  }
  return Response.json(data, { status: http, headers });
}
