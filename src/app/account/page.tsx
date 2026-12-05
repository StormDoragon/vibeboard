import { redirect } from "next/navigation";
import { AccountForm } from "@/components/account-form";
import { getUser, providers } from "@/lib/server/auth";
import { codeAuraAuthorizationPath } from "@/lib/server/codeaura";

export const metadata = { title: "Your account", robots: { index: false, follow: false } };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string; state?: string; challenge?: string }> }) {
  const { error, state, challenge } = await searchParams;
  const callback = codeAuraAuthorizationPath(state, challenge);
  if (await getUser()) redirect(callback);
  return <AccountForm providers={providers()} failed={Boolean(error)} callback={callback} />;
}
