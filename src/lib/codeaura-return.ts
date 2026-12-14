export const codeAuraToken = /^[A-Za-z0-9_-]{43}$/;

export function codeAuraAccountErrorPath(reason: string, callback: string) {
  const params = new URLSearchParams({ error: reason });
  const source = new URL(callback, "http://localhost").searchParams;
  const state = source.get("state") ?? "";
  const challenge = source.get("challenge") ?? "";
  if (codeAuraToken.test(state) && codeAuraToken.test(challenge)) {
    params.set("state", state);
    params.set("challenge", challenge);
  }
  return "/account?" + params.toString();
}
