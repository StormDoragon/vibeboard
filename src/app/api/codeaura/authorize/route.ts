import { randomBytes } from "node:crypto";
import { getAuth, getUser } from "@/lib/server/auth";
import { codeAuraGrantLifetime, codeAuraOrigin, codeAuraServiceSecret, codeAuraToken, digestCodeAuraToken } from "@/lib/server/codeaura";
import { query } from "@/lib/server/database";

const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };

export async function GET(request: Request) {
  const origin = codeAuraOrigin();
  const accountOrigin = URL.parse(process.env.BETTER_AUTH_URL || request.url);
  if (!origin || !accountOrigin || !codeAuraServiceSecret()) return new Response("CodeAura accounts are unavailable.", { status: 503, headers });
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  const challenge = params.get("challenge") ?? "";
  if (!codeAuraToken.test(state) || !codeAuraToken.test(challenge)) return new Response("Start sign-in from CodeAura.", { status: 400, headers });
  const user = await getUser(request.headers);
  const session = user && (await (await getAuth()).api.getSession({ headers: request.headers }))?.session;
  if (!session) {
    const login = new URL("/account", accountOrigin);
    login.search = new URLSearchParams({ state, challenge }).toString();
    return new Response(null, { status: 302, headers: { ...headers, location: login.href } });
  }

  const now = Date.now();
  const code = randomBytes(32).toString("base64url");
  await query("DELETE FROM codeaura_grants WHERE expires_at <= $1", [now]);
  await query("INSERT INTO codeaura_grants (code_hash, challenge, session_id, expires_at) VALUES ($1, $2, $3, $4)", [
    digestCodeAuraToken(code), challenge, session.id, now + codeAuraGrantLifetime,
  ]);
  const callback = new URL("/api/account/callback", origin);
  callback.search = new URLSearchParams({ state, code }).toString();
  return new Response(null, { status: 302, headers: { ...headers, location: callback.href } });
}
