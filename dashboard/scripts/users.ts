/**
 * Accounts for the dashboard's chat assistant (docs/AI_SPEC.md). Run where the database is:
 *
 *   npm run users -w dashboard -- list
 *   npm run users -w dashboard -- add willi --role operator     asks for the password
 *   npm run users -w dashboard -- role willi viewer
 *   npm run users -w dashboard -- password willi                 asks; signs the user out everywhere
 *   npm run users -w dashboard -- remove willi
 *
 * On the server: docker compose exec -it api npx tsx scripts/users.ts add willi --role operator
 * Roles: operator (asks and changes bot settings), viewer (asks only). Passwords: 12+ characters,
 * typed without echo, or one line on stdin when not a terminal. Never passed as an argument, so they
 * stay out of shell history and the process list.
 */
import { AuthError, createUser, listUsers, openDb, removeUser, ROLES, setPassword, setRole, type Role } from "@equitymesh/db";
import { pathToFileURL } from "node:url";
import { databaseUrl } from "../lib/server/db";

const USAGE = `usage: users list | add <name> --role operator|viewer | role <name> operator|viewer | password <name> | remove <name>`;

function readPassword(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    // piped: the first line
    return new Promise((resolve) => {
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (d) => (buf += d));
      stdin.on("end", () => resolve(buf.split(/\r?\n/)[0] ?? ""));
    });
  }
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    let pw = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(pw);
        }
        if (c === "\u0003") process.exit(130); // Ctrl+C
        if (c === "\u007f" || c === "\b") pw = pw.slice(0, -1);
        else pw += c;
      }
    };
    stdin.on("data", onData);
  });
}

async function newPassword(): Promise<string> {
  const a = await readPassword("password (12+ characters): ");
  if (!process.stdin.isTTY) return a;
  const b = await readPassword("again: ");
  if (a !== b) throw new AuthError("the passwords do not match");
  return a;
}

const role = (v: string | undefined): Role => {
  if (!ROLES.includes(v as Role)) throw new AuthError(`role must be ${ROLES.join(" or ")}`);
  return v as Role;
};

export async function main(argv: string[]): Promise<void> {
  const [cmd, name, ...rest] = argv;
  const db = await openDb({ url: databaseUrl(), authToken: process.env.DATABASE_AUTH_TOKEN });
  try {
    switch (cmd) {
      case "list": {
        const users = await listUsers(db);
        if (users.length === 0) console.log("no users yet");
        for (const u of users) console.log(`${u.name.padEnd(24)} ${u.role.padEnd(9)} since ${u.createdAt.slice(0, 10)}`);
        return;
      }
      case "add": {
        if (!name) break;
        const i = rest.indexOf("--role");
        const r = role(i >= 0 ? rest[i + 1] : undefined);
        const u = await createUser(db, name, await newPassword(), r);
        console.log(`added ${u.name} (${u.role})`);
        return;
      }
      case "role":
        if (!name) break;
        await setRole(db, name, role(rest[0]));
        console.log(`${name} is now ${rest[0]}`);
        return;
      case "password":
        if (!name) break;
        await setPassword(db, name, await newPassword());
        console.log(`password changed for ${name}; their sessions were ended`);
        return;
      case "remove":
        if (!name) break;
        await removeUser(db, name);
        console.log(`removed ${name}; their sessions were ended (their chat history is kept)`);
        return;
    }
    throw new AuthError(USAGE);
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof AuthError ? err.message : err);
    process.exit(1);
  });
}
