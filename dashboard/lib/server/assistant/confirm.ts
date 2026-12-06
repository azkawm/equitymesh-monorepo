import { addConfirmation, addMessages, finishPending, getPending, setPendingResult, userChangesSince, type Db, type PendingChange, type User } from "@equitymesh/db";
import { HttpError } from "../http";
import { LIMITS, type AssistantEnv } from "./config";
import type { Proposal } from "./tools";

// The only code path that changes the bot: a signed-in operator confirms a change the model proposed.
// The commands go one by one to the control API (docs/CONTROL_API.md) with the server's token; the
// report is written by code (docs/AI_SPEC.md R4, R5 and section 6), never by the model.

export interface ConfirmDeps {
  db: Db;
  user: User;
  env: AssistantEnv;
  /** base URL of the control API on this server (the public sites pass GET only) */
  controlBase: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type ConfirmResult = { status: "needs_second_confirmation"; summaries: string[] } | { status: "done" | "failed"; lines: string[] };

async function ownPending(db: Db, user: User, id: string): Promise<PendingChange<Proposal>> {
  const p = (await getPending(db, id)) as PendingChange<Proposal> | null;
  if (!p || p.userId !== user.id) throw new HttpError(404, "no such proposed change");
  return p;
}

export async function cancelPending(deps: { db: Db; user: User; now?: () => number }, id: string): Promise<void> {
  const p = await ownPending(deps.db, deps.user, id);
  if (!(await finishPending(deps.db, p.id, "cancelled", null, (deps.now ?? Date.now)()))) throw new HttpError(409, "this change was already handled");
  const text = `The user cancelled the proposed change: ${p.commands.map((c) => c.summary).join(" ")}`;
  await addMessages(deps.db, p.conversationId, deps.user.id, [
    { kind: "chat", role: "assistant", body: { role: "assistant", content: text, _ui: "hidden" } },
    { kind: "event", role: "assistant", body: { type: "result", pendingId: p.id, status: "cancelled", lines: ["Cancelled. Nothing was changed."] } },
  ]);
}

export async function confirmPending(deps: ConfirmDeps, id: string): Promise<ConfirmResult> {
  const { db, user, env } = deps;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  if (user.role !== "operator") throw new HttpError(403, "only an operator can change settings");
  const p = await ownPending(db, user, id);
  if (p.status !== "pending") throw new HttpError(409, "this change was already handled");
  if (Date.parse(p.expiresAt) < now()) {
    await finishPending(db, p.id, "expired", null, now());
    throw new HttpError(410, "this proposal expired; ask the assistant again");
  }

  // a reset or several changes: the first click only counts, the second one runs them
  if (p.confirms + 1 < p.confirmsNeeded) {
    await addConfirmation(db, p.id);
    return { status: "needs_second_confirmation", summaries: p.commands.map((c) => c.summary) };
  }

  const done = await userChangesSince(db, user.id, now() - 3600_000);
  if (done + p.commands.length > LIMITS.changesPerUserPerHour) {
    throw new HttpError(429, `you can make ${LIMITS.changesPerUserPerHour} setting changes per hour; ${Math.max(0, LIMITS.changesPerUserPerHour - done)} left now`);
  }

  // claim it before sending anything: a second click or tab finds it no longer pending
  if (!(await finishPending(db, p.id, "done", { sent: 0, inProgress: true }, now()))) throw new HttpError(409, "this change was already handled");

  const lines: string[] = [];
  let sent = 0;
  let applied = 0;
  let failed = false;
  const started = now();
  if (!env.controlToken) {
    lines.push("Changes are switched off on the server (no CONTROL_TOKEN). The operator has to enable them; nothing was changed.");
    failed = true;
  } else {
    for (const c of p.commands) {
      const res = await postControl(fetchImpl, deps.controlBase, env.controlToken, { ...c.body, actor: `chat-ai (${user.name})`, reason: c.reason });
      if (res.ok) {
        sent++;
        applied++;
        lines.push(`Done: ${c.summary}`);
        continue;
      }
      if (res.status !== 0) sent++; // the API received it (and refused or failed), so it counts toward the limit
      failed = true;
      lines.push(`Not done: ${c.summary} ${res.message}`);
      if (p.commands.length > 1 && c !== p.commands.at(-1)) lines.push("The remaining changes were not sent.");
      break;
    }
  }

  // R5: confirm from what the bot applied, not from the API's acceptance alone
  if (applied > 0) lines.push(...(await verify(fetchImpl, deps.controlBase, started, sleep, now)));

  const status = failed ? "failed" : "done";
  await setPendingResult(db, p.id, status, { sent, lines });
  await addMessages(db, p.conversationId, user.id, [
    // the model sees the outcome in later turns, so it never claims something else happened
    { kind: "chat", role: "assistant", body: { role: "assistant", content: `Result of the confirmed change:\n${lines.join("\n")}`, _ui: "hidden" } },
    { kind: "event", role: "assistant", body: { type: "result", pendingId: p.id, status, lines } },
  ]);
  return { status, lines };
}

async function postControl(fetchImpl: typeof fetch, base: string, token: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; message: string }> {
  let res: Response;
  try {
    res = await fetchImpl(`${base}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { ok: false, status: 0, message: "The control API did not answer; nothing was confirmed." };
  }
  if (res.ok) return { ok: true, status: res.status, message: "" };
  const error = ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "";
  // docs/AI_SPEC.md section 6; the token itself is never part of a message
  if (res.status === 401) return { ok: false, status: 401, message: "The assistant is not authorized to make changes (a token problem on the server)." };
  if (res.status === 503 && /control API is off/.test(error)) return { ok: false, status: 503, message: "Changes are switched off on the server; the operator has to enable them." };
  if (res.status === 503) return { ok: false, status: 503, message: "The bot has not finished a cycle yet; try again in a minute." };
  if (res.status === 422) return { ok: false, status: 422, message: `The bot refused: "${error}".` };
  return { ok: false, status: res.status, message: `The control API answered ${res.status}${error ? `: ${error}` : ""}.` };
}

/* eslint-disable @typescript-eslint/no-explicit-any -- control API JSON, read field by field */
async function verify(fetchImpl: typeof fetch, base: string, since: number, sleep: (ms: number) => Promise<void>, now: () => number): Promise<string[]> {
  const deadline = since + LIMITS.verifyTimeoutMs;
  for (;;) {
    let view: any = null;
    try {
      const res = await fetchImpl(`${base}/api/control`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (res.ok) view = await res.json();
    } catch {
      // try again until the deadline
    }
    const at = view?.applied?.at ? Date.parse(view.applied.at) : 0;
    if (at > since) {
      const e = view.applied.effective;
      const names = new Map<number, string>((view.applied.chains ?? []).map((c: any) => [c.chainId, c.name]));
      const out = [`The bot applied it in its cycle at ${view.applied.at}: trading ${e.activeChainIds.map((id: number) => names.get(id) ?? id).join(", ")}.`];
      if (e.ignored?.length) out.push(`The bot ignored: ${e.ignored.join("; ")}.`);
      return out;
    }
    if (now() >= deadline) break;
    await sleep(2000);
  }
  let stalled = "";
  try {
    const h: any = await (await fetchImpl(`${base}/api/health`, { cache: "no-store", signal: AbortSignal.timeout(5000) })).json();
    if (h?.bot?.breakerOpen) stalled = " The circuit breaker is open: the bot is only monitoring, and the assistant cannot close it.";
    else if (h?.bot && !h.bot.alive) stalled = " The bot looks stalled (no recent cycle); the operator should check it.";
  } catch {
    // health unknown
  }
  return [`The change is stored, but the bot has not applied it within ${LIMITS.verifyTimeoutMs / 1000} s.${stalled}`];
}
/* eslint-enable @typescript-eslint/no-explicit-any */
