import { createHash, timingSafeEqual } from "node:crypto";
import { query } from "./database";

export const codeAuraGrantLifetime = 5 * 60 * 1000;
export const codeAuraSessionLifetime = 7 * 24 * 60 * 60 * 1000;
export const codeAuraToken = /^[A-Za-z0-9_-]{43}$/;
export const codeAuraMonthlyBudget = 10_000_000_000;

export function codeAuraOrigin() {
  const url = URL.parse(process.env.CODEAURA_ORIGIN ?? "");
  if (!url || url.href !== url.origin + "/") return null;
  return url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost") ? url : null;
}

export function authorizedCodeAura(request: Request) {
  const secret = process.env.CODEAURA_SERVICE_SECRET?.trim();
  if (!secret || secret.length < 32) return false;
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
    INSERT INTO codeaura_usage (subject, period, amount) VALUES ($1, $2, $3)
    ON CONFLICT (subject) DO UPDATE SET
      period = excluded.period,
      amount = CASE WHEN codeaura_usage.period = excluded.period THEN codeaura_usage.amount + excluded.amount ELSE excluded.amount END
    WHERE codeaura_usage.period < excluded.period OR (codeaura_usage.period = excluded.period
      AND codeaura_usage.amount + excluded.amount <= $4)
    RETURNING amount
  `, [subject, period, amount, limit]);
  return rows.length > 0;
}

export async function reserveCodeAuraReview(visitor: string, dailyLimit: number, charge: number, date = new Date()) {
  if (charge > codeAuraMonthlyBudget) return "monthly";
  const day = Math.floor(date.getTime() / 86_400_000);
  const month = date.getUTCFullYear() * 12 + date.getUTCMonth();
  if (!await consume("review:" + visitor, day, 1, dailyLimit)) return "daily";
  return await consume("monthly", month, charge, codeAuraMonthlyBudget) ? "allowed" : "monthly";
}
