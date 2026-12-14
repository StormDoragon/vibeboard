import { createHash, timingSafeEqual } from "node:crypto";
import { codeAuraToken } from "@/lib/codeaura-return";
import { query } from "./database";

export { codeAuraToken };
export const codeAuraGrantLifetime = 5 * 60 * 1000;
export const codeAuraSessionLifetime = 7 * 24 * 60 * 60 * 1000;
export const codeAuraMonthlyBudget = 10_000_000_000;

export function codeAuraServiceSecret() {
  const secret = process.env.CODEAURA_SERVICE_SECRET?.trim() ?? "";
  return secret.length >= 32 ? secret : null;
}

export function codeAuraOrigin() {
  const url = URL.parse(process.env.CODEAURA_ORIGIN ?? "");
  if (!url || url.href !== url.origin + "/") return null;
  return url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost") ? url : null;
}

export function authorizedCodeAura(request: Request) {
  const secret = codeAuraServiceSecret();
  if (!secret) return false;
  const expected = Buffer.from("Bearer " + secret);
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function digestCodeAuraToken(value: string) {
  return createHash("sha256").update(value).digest("base64url");
}

export function codeAuraAuthorizationPath(state: string | undefined, challenge: string | undefined) {
  if (!codeAuraOrigin() || !state || !challenge || !codeAuraToken.test(state) || !codeAuraToken.test(challenge)) return "/";
  return "/api/codeaura/authorize?" + new URLSearchParams({ state, challenge });
}

async function consume(subject: string, period: number, amount: number, limit: number) {
  const rows = await query(`
    INSERT INTO codeaura_usage (subject, period, amount)
    SELECT $1, CAST($2 AS bigint), CAST($3 AS bigint)
    WHERE CAST($3 AS bigint) <= CAST($4 AS bigint)
    ON CONFLICT (subject) DO UPDATE SET
      period = excluded.period,
      amount = CASE WHEN codeaura_usage.period = excluded.period THEN codeaura_usage.amount + excluded.amount ELSE excluded.amount END
    WHERE codeaura_usage.period < excluded.period OR (codeaura_usage.period = excluded.period
      AND codeaura_usage.amount + excluded.amount <= CAST($4 AS bigint))
    RETURNING amount
  `, [subject, period, amount, limit]);
  return rows.length > 0;
}

async function release(subject: string, period: number, amount: number) {
  await query(`
    UPDATE codeaura_usage
    SET amount = CASE WHEN amount > CAST($3 AS bigint) THEN amount - CAST($3 AS bigint) ELSE 0 END
    WHERE subject = $1 AND period = CAST($2 AS bigint)
  `, [subject, period, amount]);
}

export async function reserveCodeAuraReview(visitor: string, dailyLimit: number, charge: number, date = new Date()) {
  if (charge < 1 || charge > codeAuraMonthlyBudget) return "monthly";
  if (dailyLimit < 1) return "daily";
  const day = Math.floor(date.getTime() / 86_400_000);
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  const review = "review:" + visitor;
  if (!await consume("monthly", month, charge, codeAuraMonthlyBudget)) return "monthly";
  if (!await consume(review, day, 1, dailyLimit)) {
    await release("monthly", month, charge);
    return "daily";
  }
  return "allowed";
}
