import { service } from "../../server/firebase.js";

export async function GET(req) {
  const r = service().handshake(new URL(req.url).searchParams);
  return new Response(r.body ?? "", {
    status: r.http,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function POST(req) {
  const rawBody = Buffer.from(await req.arrayBuffer());
  const r = await service().webhook(rawBody, req.headers.get("x-hub-signature-256"));
  return new Response(null, { status: r.http });
}
