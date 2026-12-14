import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getAuth } from "@/lib/server/auth";
import { billingAccount, billingConfigured } from "@/lib/server/billing";
import { authorizedCodeAura, codeAuraMonthlyBudget, codeAuraSessionLifetime, codeAuraToken, digestCodeAuraToken, reserveCodeAuraReview } from "@/lib/server/codeaura";
import { query } from "@/lib/server/database";

const token = z.string().regex(codeAuraToken);
const id = z.uuid();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reserve"), visitor: token, dailyLimit: z.union([z.literal(3), z.literal(20)]), charge: z.int().min(1).max(codeAuraMonthlyBudget) }),
  z.object({ action: z.literal("exchange"), code: token, verifier: token }),
  z.object({ action: z.literal("session"), token }),
  z.object({ action: z.literal("signOut"), token }),
  z.object({ action: z.literal("list"), token }),
  z.object({ action: z.literal("read"), token, id }),
  z.object({ action: z.literal("delete"), token, id }),
  z.object({ action: z.literal("save"), token, id, snapshot: z.string().max(512), report: z.string().max(120_000) }),
]);

function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "cache-control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!authorizedCodeAura(request)) return reply({ error: "Account service unavailable." }, 401);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Invalid account request." }, 400);
  const data = parsed.data;
  await getAuth();

  if (data.action === "reserve") {
    return reply({ result: await reserveCodeAuraReview(data.visitor, data.dailyLimit, data.charge) });
  }

  const now = Date.now();
  if (data.action === "exchange") {
    const [grant] = await query<{ session_id: string }>(`
      DELETE FROM codeaura_grants WHERE code_hash = $1 AND challenge = $2 AND expires_at > $3 RETURNING session_id
    `, [digestCodeAuraToken(data.code), digestCodeAuraToken(data.verifier), now]);
    if (!grant) return reply({ error: "Sign-in expired. Start again from CodeAura." }, 401);
    const sessionToken = randomBytes(32).toString("base64url");
    await query("DELETE FROM codeaura_sessions WHERE expires_at <= $1", [now]);
    await query("INSERT INTO codeaura_sessions (token_hash, session_id, expires_at) VALUES ($1, $2, $3)", [
      digestCodeAuraToken(sessionToken), grant.session_id, now + codeAuraSessionLifetime,
    ]);
    return reply({ token: sessionToken });
  }

  const tokenHash = digestCodeAuraToken(data.token);
  if (data.action === "signOut") {
    await query("DELETE FROM codeaura_sessions WHERE token_hash = $1", [tokenHash]);
    return reply({ success: true });
  }

  const [session] = await query<{ user_id: string; expires: string | number | Date }>(`
    SELECT s."userId" AS user_id, s."expiresAt" AS expires
    FROM codeaura_sessions c JOIN "session" s ON c.session_id = s.id
    WHERE c.token_hash = $1 AND c.expires_at > $2
  `, [tokenHash, now]);
  if (!session || !(new Date(session.expires).getTime() > now)) return reply({ error: "Sign in to CodeAura to continue." }, 401);

  const userId = session.user_id;
  if (data.action === "list") {
    const reports = await query<{ id: string; snapshot: string }>(`
      SELECT report_id AS id, snapshot FROM codeaura_reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50
    `, [userId]);
    return reply({ reports });
  }
  if (data.action === "read") {
    const [row] = await query<{ report: string }>("SELECT report FROM codeaura_reports WHERE user_id = $1 AND report_id = $2", [userId, data.id]);
    if (!row) return reply({ error: "This saved report isn’t available." }, 404);
    try {
      return reply({ report: JSON.parse(row.report) as unknown });
    } catch {
      return reply({ error: "This saved report isn’t available." }, 404);
    }
  }
  if (data.action === "delete") {
    await query("DELETE FROM codeaura_reports WHERE user_id = $1 AND report_id = $2", [userId, data.id]);
    return reply({ success: true });
  }

  const { pro } = await billingAccount(userId);
  if (data.action === "session") return reply({ id: userId, pro, billing: billingConfigured() });
  if (!pro) return reply({ error: "Pro is required to save reports." }, 403);
  await query(`
    INSERT INTO codeaura_reports (user_id, report_id, created_at, snapshot, report)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, report_id) DO NOTHING
  `, [userId, data.id, now, data.snapshot, data.report]);
  return reply({ success: true });
}
