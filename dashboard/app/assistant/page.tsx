import { getConversation, listConversations } from "@equitymesh/db";
import type { Metadata } from "next";
import { AssistantChat } from "@/components/assistant/chat";
import { assistantEnv } from "@/lib/server/assistant/config";
import { transcript } from "@/lib/server/assistant/transcript";
import { getDb } from "@/lib/server/db";
import { pageActor } from "@/lib/server/page-session";

export const metadata: Metadata = { title: "Assistant" };

type Search = Promise<Record<string, string | string[] | undefined>>;

// The chat assistant (docs/AI_SPEC.md). Anyone can ask (guests: questions only, kept per browser);
// operators sign in to change bot settings, confirming each change; viewers can only ask.
export default async function AssistantPage({ searchParams }: { searchParams: Search }) {
  const user = await pageActor();

  const db = await getDb();
  const c = (await searchParams).c;
  const conversations = user ? await listConversations(db, user.id) : [];
  const current = user && typeof c === "string" ? await getConversation(db, user.id, c) : null;
  const items = current ? await transcript(db, current.id) : [];

  return (
    // keyed by conversation: switching conversations remounts the chat with the server's data
    <AssistantChat
      key={current?.id ?? "new"}
      user={user && !user.guest ? { name: user.name, role: user.role } : null}
      conversations={conversations.map((x) => ({ id: x.id, title: x.title, updatedAt: x.updatedAt }))}
      conversationId={current?.id ?? null}
      initialItems={items}
      enabled={assistantEnv().apiKey !== null}
    />
  );
}
