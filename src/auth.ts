import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { config } from "./config.ts";
import { db, type User } from "./db.ts";
import { sendSignInLink } from "./email.ts";
import { hash, newId, newToken } from "./ids.ts";
import { allow, UserError } from "./limits.ts";

export type Env = { Variables: { user: User } };

const LINK_MS = 20 * 60_000;
const SESSION_MS = 30 * 24 * 3_600_000;
const COOKIE = config.production ? "__Host-session" : "session";
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;

function visitorAddress(c: Context): string {
  return (config.clientIpHeader && c.req.header(config.clientIpHeader)) || getConnInfo(c).remote.address || "unknown";
}

export async function requestLink(c: Context, typedEmail: string): Promise<string> {
  const email = typedEmail.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) throw new UserError("That doesn't look like an email address.");
  if (!allow(`link-ip:${visitorAddress(c)}`, 20) || !allow(`link:${email}`, 5)) {
    throw new UserError("Too many sign-in links asked for. Please try again in an hour.");
  }
  const token = newToken();
  db.run("DELETE FROM login_tokens WHERE expires_at < ?", Date.now());
  db.run("INSERT INTO login_tokens (hash, email, expires_at) VALUES (?, ?, ?)", hash(token), email, Date.now() + LINK_MS);
  await sendSignInLink(email, token);
  return email;
}

/** Uses up the link. Returns false if it was already used or has run out. */
export function signIn(c: Context, token: string): boolean {
  const user = db.transaction(() => {
    const link = db.one<{ email: string }>(
      "DELETE FROM login_tokens WHERE hash = ? AND expires_at > ? RETURNING email",
      hash(token),
      Date.now(),
    );
    if (!link) return;
    db.run("INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, ?, ?)", newId(), link.email, Date.now());
    return db.one<User>("SELECT * FROM users WHERE email = ?", link.email);
  });
  if (!user) return false;
  const session = newToken();
  db.run("DELETE FROM sessions WHERE expires_at < ?", Date.now());
  db.run("INSERT INTO sessions (hash, user_id, expires_at) VALUES (?, ?, ?)", hash(session), user.id, Date.now() + SESSION_MS);
  setCookie(c, COOKIE, session, {
    httpOnly: true,
    secure: config.production,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_MS / 1000,
  });
  return true;
}

export function signOut(c: Context) {
  const session = getCookie(c, COOKIE);
  if (session) db.run("DELETE FROM sessions WHERE hash = ?", hash(session));
  deleteCookie(c, COOKIE, { path: "/", secure: config.production });
}

export function currentUser(c: Context): User | undefined {
  const session = getCookie(c, COOKIE);
  if (!session) return;
  return db.one<User>(
    "SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.hash = ? AND sessions.expires_at > ?",
    hash(session),
    Date.now(),
  );
}

export const signedIn: MiddlewareHandler<Env> = async (c, next) => {
  const user = currentUser(c);
  if (!user) return c.redirect("/signin");
  c.set("user", user);
  await next();
};

/** Browsers say where a form was sent from. Only accept forms from our own pages. */
export const sameSiteForms: MiddlewareHandler = async (c, next) => {
  const fromProvider = c.req.path.startsWith("/twilio/") || c.req.path === "/stripe/webhook";
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !fromProvider && c.req.header("origin") !== config.publicOrigin) {
    return c.text("This form was sent from another site.", 403);
  }
  await next();
};
