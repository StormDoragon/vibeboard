import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Stripe from "stripe";
import { codeAuraAccountErrorPath, codeAuraToken } from "../src/lib/codeaura-return";

const dataDir = mkdtempSync(join(tmpdir(), "vibeboard-"));
const authSecret = "test-auth-secret-must-be-32-characters-min";
const serviceSecret = "test-codeaura-service-secret-32chars";
const webhookSecret = "whsec_" + "b".repeat(32);
const monthlyPrice = "price_monthly_test";
const yearlyPrice = "price_yearly_test";

process.env.VIBEBOARD_DATA_DIR = dataDir;
process.env.BETTER_AUTH_SECRET = authSecret;
process.env.BETTER_AUTH_URL = "http://localhost:3000";
process.env.CODEAURA_ORIGIN = "http://localhost:3001";
process.env.CODEAURA_SERVICE_SECRET = serviceSecret;
process.env.STRIPE_SECRET_KEY = "sk_test_" + "a".repeat(24);
process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
process.env.STRIPE_MONTHLY_PRICE_ID = monthlyPrice;
process.env.STRIPE_YEARLY_PRICE_ID = yearlyPrice;
delete process.env.DATABASE_URL;
delete process.env.SMTP_URL;
delete process.env.EMAIL_FROM;
delete process.env.VERCEL;
delete process.env.CF_PAGES;

const { getAuth } = await import("../src/lib/server/auth");
const { POST: accountPost } = await import("../src/app/api/codeaura/route");
const { GET: authorizeGet } = await import("../src/app/api/codeaura/authorize/route");
const { POST: billingPost } = await import("../src/app/api/billing/route");
const { POST: webhookPost } = await import("../src/app/api/billing/webhook/route");
const {
  billingAccount,
  billingConfigured,
  openBilling,
  stripeTestMode,
  syncSubscription,
} = await import("../src/lib/server/billing");
const {
  codeAuraAuthorizationPath,
  codeAuraMonthlyBudget,
  codeAuraOrigin,
  reserveCodeAuraReview,
} = await import("../src/lib/server/codeaura");
const { query } = await import("../src/lib/server/database");

function token() {
  return randomBytes(32).toString("base64url");
}

function cookieHeader(response: Response) {
  return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
}

function serviceRequest(body: unknown) {
  return new Request("http://localhost:3000/api/codeaura", {
    method: "POST",
    headers: {
      authorization: "Bearer " + serviceSecret,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

async function authCall(path: string, body: Record<string, string>) {
  const auth = await getAuth();
  return auth.handler(new Request("http://localhost:3000/api/auth/" + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  }));
}

test("preserves a CodeAura handoff when sign-in fails", () => {
  const state = token();
  const challenge = token();
  const callback = "/api/codeaura/authorize?" + new URLSearchParams({ state, challenge }).toString();
  assert.match(state, codeAuraToken);
  assert.equal(
    codeAuraAccountErrorPath("google", callback),
    "/account?" + new URLSearchParams({ error: "google", state, challenge }).toString(),
  );
  assert.equal(codeAuraAccountErrorPath("magic", "/"), "/account?error=magic");
});

test("accepts only an https origin or localhost for CodeAura", () => {
  const previous = process.env.CODEAURA_ORIGIN;
  const state = token();
  const challenge = token();
  process.env.CODEAURA_ORIGIN = "https://codeaura.example.com";
  assert.equal(codeAuraOrigin()?.origin, "https://codeaura.example.com");
  assert.equal(
    codeAuraAuthorizationPath(state, challenge),
    "/api/codeaura/authorize?" + new URLSearchParams({ state, challenge }).toString(),
  );
  process.env.CODEAURA_ORIGIN = "https://codeaura.example.com/app";
  assert.equal(codeAuraOrigin(), null);
  assert.equal(codeAuraAuthorizationPath(state, challenge), "/");
  process.env.CODEAURA_ORIGIN = "http://evil.example";
  assert.equal(codeAuraOrigin(), null);
  process.env.CODEAURA_ORIGIN = previous;
});

test("signs people up, hands CodeAura a one-time token, and follows Stripe test mode", async () => {
  assert.equal(billingConfigured(), true);
  assert.equal(stripeTestMode("sk_live_secret"), false);
  assert.equal(stripeTestMode("rk_test_restricted"), true);

  const created = await authCall("sign-up/email", {
    email: "ada@example.com",
    password: "password1",
    name: "Ada Lovelace",
  });
  assert.equal(created.status, 200);
  const createdBody = await created.json() as { user: { id: string; email: string } };
  const sessionCookie = cookieHeader(created);
  assert.match(sessionCookie, /better-auth\.session_token=/);

  const wrong = await authCall("sign-in/email", { email: "ada@example.com", password: "not-the-password" });
  assert.equal(wrong.status, 401);

  const noCustomerPortal = await billingPost(new Request("http://localhost:3000/api/billing", {
    method: "POST",
    headers: { origin: "http://localhost:3000", cookie: sessionCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "portal" }),
  }));
  assert.equal(noCustomerPortal.status, 404);

  const state = token();
  const verifier = token();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const signedOut = await authorizeGet(new Request(
    "http://localhost:3000/api/codeaura/authorize?" + new URLSearchParams({ state, challenge }),
  ));
  assert.equal(signedOut.status, 302);
  assert.equal(signedOut.headers.get("location"), "http://localhost:3000/account?" + new URLSearchParams({ state, challenge }));

  const badStart = await authorizeGet(new Request("http://localhost:3000/api/codeaura/authorize?state=short&challenge=short", {
    headers: { cookie: sessionCookie },
  }));
  assert.equal(badStart.status, 400);

  const granted = await authorizeGet(new Request(
    "http://localhost:3000/api/codeaura/authorize?" + new URLSearchParams({ state, challenge }),
    { headers: { cookie: sessionCookie } },
  ));
  assert.equal(granted.status, 302);
  const callback = new URL(granted.headers.get("location") ?? "");
  assert.equal(callback.origin, "http://localhost:3001");
  assert.equal(callback.pathname, "/api/account/callback");
  assert.equal(callback.searchParams.get("state"), state);
  const code = callback.searchParams.get("code") ?? "";
  assert.match(code, codeAuraToken);

  const missingAuth = await accountPost(new Request("http://localhost:3000/api/codeaura", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "session", token: token() }),
  }));
  assert.equal(missingAuth.status, 401);

  const badVerifier = await accountPost(serviceRequest({ action: "exchange", code, verifier: token() }));
  assert.equal(badVerifier.status, 401);

  const exchanged = await accountPost(serviceRequest({ action: "exchange", code, verifier }));
  assert.equal(exchanged.status, 200);
  const { token: appToken } = await exchanged.json() as { token: string };
  assert.match(appToken, codeAuraToken);
  const replay = await accountPost(serviceRequest({ action: "exchange", code, verifier }));
  assert.equal(replay.status, 401);

  const session = await accountPost(serviceRequest({ action: "session", token: appToken }));
  assert.equal(session.status, 200);
  const account = await session.json() as { id: string; pro: boolean; billing: boolean };
  assert.equal(account.id, createdBody.user.id);
  assert.equal(account.pro, false);
  assert.equal(account.billing, true);

  const reportId = randomUUID();
  const blocked = await accountPost(serviceRequest({
    action: "save", token: appToken, id: reportId, snapshot: "score", report: "{\"ok\":true}",
  }));
  assert.equal(blocked.status, 403);

  const listed = await accountPost(serviceRequest({ action: "list", token: appToken }));
  assert.deepEqual(await listed.json(), { reports: [] });

  const calls: string[] = [];
  const fake = {
    customers: {
      create: async () => {
        calls.push("customer");
        return { id: "cus_test_ada" };
      },
    },
    billingPortal: {
      sessions: {
        create: async () => {
          calls.push("portal");
          return { url: "https://billing.stripe.com/p/session/test_portal" };
        },
      },
    },
    checkout: {
      sessions: {
        list: async () => ({ data: calls.includes("checkout") ? [{ url: "https://checkout.stripe.com/c/pay/cs_test_open" }] : [] }),
        create: async (params: { line_items: { price: string }[]; success_url: string }) => {
          calls.push("checkout");
          assert.equal(params.line_items[0]?.price, monthlyPrice);
          assert.match(params.success_url, /billing=success/);
          return { url: "https://checkout.stripe.com/c/pay/cs_test_new" };
        },
      },
    },
    subscriptions: {
      list: async () => ({ data: [] as { status: string }[] }),
      retrieve: async (id: string) => ({
        id,
        status: "active",
        items: { data: [{ price: { id: monthlyPrice } }] },
      }),
    },
  };
  const checkoutUrl = await openBilling(createdBody.user, "monthly", fake as unknown as Stripe);
  assert.equal(checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_new");
  const reused = await openBilling(createdBody.user, "yearly", fake as unknown as Stripe);
  assert.equal(reused, "https://checkout.stripe.com/c/pay/cs_test_open");
  assert.deepEqual(calls.filter((call) => call === "customer"), ["customer"]);

  const stored = await billingAccount(createdBody.user.id);
  assert.equal(stored.customerId, "cus_test_ada");
  assert.equal(stored.pro, false);

  await syncSubscription({
    id: "evt_ineligible",
    type: "customer.subscription.updated",
    created: 20,
    data: { object: { id: "sub_test_ada", customer: "cus_test_ada" } },
  } as Stripe.Event, {
    subscriptions: { retrieve: async () => ({ id: "sub_test_ada", status: "active", items: { data: [{ price: { id: "price_other" } }] } }) },
  } as unknown as Stripe);
  assert.equal((await billingAccount(createdBody.user.id)).pro, false);

  await syncSubscription({
    id: "evt_active",
    type: "customer.subscription.created",
    created: 30,
    data: { object: { id: "sub_test_ada", customer: "cus_test_ada" } },
  } as Stripe.Event, fake as unknown as Stripe);
  assert.equal((await billingAccount(createdBody.user.id)).pro, true);

  await syncSubscription({
    id: "evt_old",
    type: "customer.subscription.deleted",
    created: 10,
    data: { object: { id: "sub_test_ada", customer: "cus_test_ada", status: "canceled", items: { data: [{ price: { id: monthlyPrice } }] } } },
  } as Stripe.Event, fake as unknown as Stripe);
  assert.equal((await billingAccount(createdBody.user.id)).pro, true);

  const proSession = await accountPost(serviceRequest({ action: "session", token: appToken }));
  assert.equal((await proSession.json() as { pro: boolean }).pro, true);
  const portal = await openBilling(createdBody.user, "portal", fake as unknown as Stripe);
  assert.equal(portal, "https://billing.stripe.com/p/session/test_portal");

  const snapshot = "saved-score";
  const report = JSON.stringify({ summary: "Steady" });
  const saved = await accountPost(serviceRequest({ action: "save", token: appToken, id: reportId, snapshot, report }));
  assert.deepEqual(await saved.json(), { success: true });
  const history = await accountPost(serviceRequest({ action: "list", token: appToken }));
  assert.deepEqual(await history.json(), { reports: [{ id: reportId, snapshot }] });
  const read = await accountPost(serviceRequest({ action: "read", token: appToken, id: reportId }));
  assert.deepEqual(await read.json(), { report: { summary: "Steady" } });
  const missingReport = await accountPost(serviceRequest({ action: "read", token: appToken, id: randomUUID() }));
  assert.equal(missingReport.status, 404);

  await query("UPDATE codeaura_reports SET report = $1 WHERE report_id = $2", ["not-json", reportId]);
  const corrupt = await accountPost(serviceRequest({ action: "read", token: appToken, id: reportId }));
  assert.equal(corrupt.status, 404);
  await query("UPDATE codeaura_reports SET report = $1 WHERE report_id = $2", [report, reportId]);

  const removed = await accountPost(serviceRequest({ action: "delete", token: appToken, id: reportId }));
  assert.deepEqual(await removed.json(), { success: true });
  const afterDelete = await accountPost(serviceRequest({ action: "list", token: appToken }));
  assert.deepEqual(await afterDelete.json(), { reports: [] });

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
  const livePayload = JSON.stringify({
    id: "evt_live",
    object: "event",
    livemode: true,
    type: "customer.subscription.deleted",
    created: 40,
    data: { object: { id: "sub_test_ada", object: "subscription", customer: "cus_test_ada", status: "canceled", items: { data: [] } } },
  });
  const live = await webhookPost(new Request("http://localhost:3000/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload: livePayload, secret: webhookSecret }) },
    body: livePayload,
  }));
  assert.equal(live.status, 400);
  assert.equal((await billingAccount(createdBody.user.id)).pro, true);

  const invalid = await webhookPost(new Request("http://localhost:3000/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": "t=1,v1=deadbeef" },
    body: livePayload,
  }));
  assert.equal(invalid.status, 400);

  const cancelPayload = JSON.stringify({
    id: "evt_cancel",
    object: "event",
    livemode: false,
    type: "customer.subscription.deleted",
    created: 50,
    data: {
      object: {
        id: "sub_test_ada",
        object: "subscription",
        customer: "cus_test_ada",
        status: "canceled",
        items: { data: [{ id: "si_test", price: { id: monthlyPrice } }] },
      },
    },
  });
  const canceled = await webhookPost(new Request("http://localhost:3000/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload: cancelPayload, secret: webhookSecret }) },
    body: cancelPayload,
  }));
  assert.equal(canceled.status, 200);
  assert.equal((await billingAccount(createdBody.user.id)).pro, false);
  const freeAgain = await accountPost(serviceRequest({
    action: "save", token: appToken, id: randomUUID(), snapshot: "x", report: "{}",
  }));
  assert.equal(freeAgain.status, 403);

  await syncSubscription({
    id: "evt_past_due",
    type: "customer.subscription.updated",
    created: 60,
    data: { object: { id: "sub_test_ada", customer: "cus_test_ada" } },
  } as Stripe.Event, {
    subscriptions: { retrieve: async () => ({ id: "sub_test_ada", status: "past_due", items: { data: [{ price: { id: yearlyPrice } }] } }) },
  } as unknown as Stripe);
  assert.equal((await billingAccount(createdBody.user.id)).pro, false);

  const ended = await accountPost(serviceRequest({ action: "signOut", token: appToken }));
  assert.equal(ended.status, 200);
  const afterSignOut = await accountPost(serviceRequest({ action: "session", token: appToken }));
  assert.equal(afterSignOut.status, 401);
  const stillOnVibeBoard = await authorizeGet(new Request(
    "http://localhost:3000/api/codeaura/authorize?" + new URLSearchParams({ state: token(), challenge: token() }),
    { headers: { cookie: sessionCookie } },
  ));
  assert.equal(stillOnVibeBoard.status, 302);
  assert.match(stillOnVibeBoard.headers.get("location") ?? "", /^http:\/\/localhost:3001\/api\/account\/callback/);

  const guestBilling = await billingPost(new Request("http://localhost:3000/api/billing", {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({ action: "monthly" }),
  }));
  assert.equal(guestBilling.status, 401);
  const foreignBilling = await billingPost(new Request("http://localhost:3000/api/billing", {
    method: "POST",
    headers: { origin: "https://evil.example", cookie: sessionCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "monthly" }),
  }));
  assert.equal(foreignBilling.status, 403);

  const previousKey = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "sk_live_" + "a".repeat(24);
  assert.equal(billingConfigured(), false);
  await assert.rejects(() => openBilling(createdBody.user, "monthly", fake as unknown as Stripe), /test mode/);
  const liveKey = await billingPost(new Request("http://localhost:3000/api/billing", {
    method: "POST",
    headers: { origin: "http://localhost:3000", cookie: sessionCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "monthly" }),
  }));
  assert.equal(liveKey.status, 503);
  process.env.STRIPE_SECRET_KEY = previousKey;

  const previousSecret = process.env.CODEAURA_SERVICE_SECRET;
  process.env.CODEAURA_SERVICE_SECRET = "too-short";
  const unavailable = await authorizeGet(new Request(
    "http://localhost:3000/api/codeaura/authorize?" + new URLSearchParams({ state: token(), challenge: token() }),
  ));
  assert.equal(unavailable.status, 503);
  process.env.CODEAURA_SERVICE_SECRET = previousSecret;
});

test("limits CodeAura reviews per day and per month", async () => {
  await getAuth();
  const january = new Date("2020-01-15T00:00:00Z");
  const february = new Date("2020-02-15T00:00:00Z");
  const march = new Date("2020-03-15T00:00:00Z");
  const visitor = token();
  const burst = await Promise.all(Array.from({ length: 8 }, () => reserveCodeAuraReview(visitor, 3, 25, january)));
  assert.equal(burst.filter((result) => result === "allowed").length, 3);
  assert.equal(burst.filter((result) => result === "daily").length, 5);

  const budgetVisitor = token();
  assert.equal(await reserveCodeAuraReview(budgetVisitor, 20, codeAuraMonthlyBudget, february), "allowed");
  assert.equal(await reserveCodeAuraReview(budgetVisitor, 20, 1, february), "monthly");
  const [daily] = await query<{ amount: number | string }>(
    "SELECT amount FROM codeaura_usage WHERE subject = $1",
    ["review:" + budgetVisitor],
  );
  assert.equal(Number(daily?.amount), 1);

  const blockedVisitor = token();
  assert.equal(await reserveCodeAuraReview(blockedVisitor, 1, 40, march), "allowed");
  assert.equal(await reserveCodeAuraReview(blockedVisitor, 1, 40, march), "daily");
  const [monthly] = await query<{ amount: number | string }>(
    "SELECT amount FROM codeaura_usage WHERE subject = 'monthly'",
  );
  assert.equal(Number(monthly?.amount), 40);

  const rejected = await accountPost(serviceRequest({ action: "reserve", visitor, dailyLimit: 4, charge: 10 }));
  assert.equal(rejected.status, 400);
  const reserved = await accountPost(serviceRequest({ action: "reserve", visitor: token(), dailyLimit: 3, charge: 10 }));
  assert.equal((await reserved.json() as { result: string }).result, "allowed");
});
