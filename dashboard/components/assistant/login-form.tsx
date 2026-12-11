"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { withBase } from "@/lib/base-path";

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(withBase("/api/auth/login"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: form.get("name"), password: form.get("password") }),
      });
      if (!res.ok) {
        setError(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `sign-in failed (${res.status})`);
        return;
      }
      router.replace(next);
      router.refresh();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5 rounded-md border border-border bg-surface p-6" noValidate>
      <label className="block">
        <span className="font-mono text-xs text-muted">Name</span>
        <input name="name" autoComplete="username" required className="mt-1.5 block min-h-11 w-full rounded-[4px] border border-border-strong bg-canvas px-3 text-text" />
      </label>
      <label className="block">
        <span className="font-mono text-xs text-muted">Password</span>
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="mt-1.5 block min-h-11 w-full rounded-[4px] border border-border-strong bg-canvas px-3 text-text"
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className="press inline-flex min-h-11 items-center rounded-[4px] bg-primary px-5 font-medium text-canvas disabled:opacity-60">
        {busy ? "Signing In…" : "Sign In"}
      </button>
    </form>
  );
}
