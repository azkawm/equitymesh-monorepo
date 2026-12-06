import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/assistant/login-form";
import { PageHeader } from "@/components/ui/page-header";
import { pageUser } from "@/lib/server/page-session";

export const metadata: Metadata = { title: "Sign In" };

type Search = Promise<Record<string, string | string[] | undefined>>;

// only same-site paths, so a crafted link cannot send a signed-in user elsewhere
const safeNext = (v: string | string[] | undefined) => (typeof v === "string" && /^\/(?!\/)[\w\-/?=&.]*$/.test(v) ? v : "/assistant");

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const next = safeNext((await searchParams).next);
  if (await pageUser()) redirect(next);
  return (
    <div className="mx-auto max-w-md space-y-8">
      <PageHeader title="Sign In">
        <p>Anyone can ask the assistant questions without an account. Sign in to change the bot&apos;s settings (operators, after you confirm each change). Accounts are created by the operator on the server.</p>
      </PageHeader>
      <LoginForm next={next} />
    </div>
  );
}
