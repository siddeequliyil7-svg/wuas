import { service } from "../../server/firebase.js";

export async function GET(req) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const { http, ...data } = await service().status(token);
  return Response.json(data, { status: http, headers: { "Cache-Control": "no-store" } });
}
