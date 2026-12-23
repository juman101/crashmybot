import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import { config } from "../config.ts";
import type { User } from "../db.ts";

export const Mark = () => (
  <svg class="mark" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="16" r="16" fill="#14171a" />
    <circle cx="16" cy="16" r="13" fill="#ffd60a" />
    <path d="M16 3a13 13 0 0 1 13 13H16zM16 29A13 13 0 0 1 3 16h13z" fill="#14171a" />
  </svg>
);

export function Layout(props: {
  title: string;
  description?: string;
  user?: User;
  /** Hide the page from search engines. */
  hidden?: boolean;
  /** Leave out our own menu, for reports an agency shows its client. */
  bare?: boolean;
  children: Child;
}) {
  const { title, description, user, hidden, bare, children } = props;
  return (
    <>
      {raw("<!DOCTYPE html>")}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{title}</title>
          {description && <meta name="description" content={description} />}
          {description && <meta property="og:title" content={title} />}
          {description && <meta property="og:description" content={description} />}
          {hidden && <meta name="robots" content="noindex, nofollow" />}
          <meta name="theme-color" content="#ffd60a" />
          <link rel="icon" href="/assets/mark.svg" type="image/svg+xml" />
          <link rel="preload" href="/assets/archivo.woff2" as="font" type="font/woff2" crossorigin="" />
          <link rel="stylesheet" href="/assets/style.css" />
          <script src="/assets/app.js" defer></script>
        </head>
        <body>
          <a class="skip" href="#main">
            Skip to content
          </a>
          {config.demo && (
            <p class="demo-bar">Demo mode: conversations and results are made up. Turn DEMO_MODE off for real tests.</p>
          )}
          {!bare && (
            <header class="top">
              <a class="brand" href={user ? "/bots" : "/"}>
                <Mark /> CrashMyBot
              </a>
              <nav aria-label="Main">
                {user ? (
                  <>
                    <a href="/bots">Bots</a>
                    <a href="/account">Account</a>
                  </>
                ) : (
                  <>
                    <a href="/sample">Sample report</a>
                    <a href="/#pricing">Pricing</a>
                    <a href="/signin">Sign in</a>
                  </>
                )}
              </nav>
            </header>
          )}
          <main id="main">{children}</main>
          {bare ? (
            <footer class="bottom">
              <p>
                Tested with <a href={config.publicOrigin}>CrashMyBot</a>
              </p>
            </footer>
          ) : (
            <footer class="bottom">
              <p>
                {config.companyName} · <a href={`mailto:${config.supportEmail}`}>{config.supportEmail}</a>
              </p>
              <p>
                <a href="/terms">Terms</a> <a href="/privacy">Privacy</a> <a href={config.sourceUrl}>Source code</a>
              </p>
            </footer>
          )}
        </body>
      </html>
    </>
  );
}

export const Notice = ({ error, children }: { error?: boolean; children: Child }) => (
  <p class={error ? "notice bad" : "notice"} role={error ? "alert" : "status"}>
    {children}
  </p>
);

export function Field(props: {
  label: string;
  name: string;
  hint?: string;
  value?: string;
  rows?: number;
  type?: string;
  required?: boolean;
  max: number;
  placeholder?: string;
  autocomplete?: string;
}) {
  const { label, name, hint, value = "", rows, type = "text", required, max, placeholder, autocomplete } = props;
  const shared = {
    id: name,
    name,
    required,
    maxlength: max,
    placeholder,
    "aria-describedby": hint ? `${name}-hint` : undefined,
  };
  return (
    <div class="field">
      <label for={name}>
        {label} {!required && <span class="optional">optional</span>}
      </label>
      {hint && <p id={`${name}-hint`}>{hint}</p>}
      {rows ? (
        <textarea {...shared} rows={rows}>
          {value}
        </textarea>
      ) : (
        <input {...shared} type={type} value={value} autocomplete={autocomplete} />
      )}
    </div>
  );
}

export const PostButton = ({ to, label, kind = "plain" }: { to: string; label: string; kind?: "main" | "plain" | "danger" }) => (
  <form method="post" action={to}>
    <button class={kind}>{label}</button>
  </form>
);

/** A dangerous button that needs a second click, without any script. */
export const Confirm = ({ open, warning, to, label }: { open: string; warning: string; to: string; label: string }) => (
  <details class="confirm">
    <summary>{open}</summary>
    <p>{warning}</p>
    <PostButton to={to} label={label} kind="danger" />
  </details>
);

export const day = (time: number) =>
  new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
