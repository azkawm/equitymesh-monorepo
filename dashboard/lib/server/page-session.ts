import { guestUser, sessionUser, type User } from "@equitymesh/db";
import { cookies } from "next/headers";
import { getDb } from "./db";
import { GUEST_COOKIE, SESSION_COOKIE } from "./session";

/** The signed-in user for a server component (pages), or null. */
export async function pageUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? sessionUser(await getDb(), token) : null;
}

/** The signed-in user, else this browser's guest, else null (not asked anything yet). */
export async function pageActor(): Promise<User | null> {
  return (await pageUser()) ?? guestUser(await getDb(), (await cookies()).get(GUEST_COOKIE)?.value);
}
