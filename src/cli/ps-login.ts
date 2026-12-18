// Runs on your PC. Opens a headed Chromium with the persistent profile, waits for you to sign in via SSO,
// then extracts ONLY JSESSIONID and psaid. Cookie values are never printed.
//   npx tsx src/cli/ps-login.ts --local
//   npx tsx src/cli/ps-login.ts --server https://ps-mcp.example.com --secret <SESSION_PUSH_SECRET>
import { chromium } from "playwright";
import { Command } from "commander";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHROME_UA } from "../ps/client.js";
import { assertAllowed } from "../ps/allowlist.js";

const program = new Command()
  .name("ps-login")
  .description("Sign in to PowerSchool in a browser and hand the session to the MCP server")
  .option("--local", "write the session to .auth/session.json (stdio mode)")
  .option("--server <url>", "POST the session to <url>/session on a deployed server (default: PUBLIC_URL)")
  .option("--secret <secret>", "SESSION_PUSH_SECRET for --server (default: env SESSION_PUSH_SECRET)")
  .option("--url <url>", "PowerSchool base URL (default: PS_BASE_URL)")
  .option("--profile <dir>", "persistent browser profile", ".auth/profile")
  .option("--out <file>", "session file for --local", ".auth/session.json")
  .option("--timeout-min <n>", "minutes to wait for sign-in", (v) => parseInt(v, 10), 5)
  .parse();

const o = program.opts<{ local?: boolean; server?: string; secret?: string; url?: string; profile: string; out: string; timeoutMin: number }>();
const fatal = (m: string): never => {
  console.error(`ps-login: ${m}`);
  process.exit(1);
};

const base = (o.url ?? process.env.PS_BASE_URL ?? "").replace(/\/+$/, "");
if (!/^https:\/\/[^/\s]+$/.test(base)) fatal("set PS_BASE_URL (or --url) to your PowerSchool https URL");
const server = (o.server ?? (o.local ? undefined : process.env.PUBLIC_URL))?.replace(/\/+$/, "");
const secret = o.secret ?? process.env.SESSION_PUSH_SECRET;
if (!o.local && !server) fatal("pass --local, or --server <url> (or set PUBLIC_URL)");
if (server && !secret) fatal("--server needs --secret (or SESSION_PUSH_SECRET in .env)");
if (server && !/^https?:\/\//.test(server)) fatal("--server must be an http(s) URL");
if (server?.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(server)) fatal("--server must use https (http is only allowed for localhost)");

const host = new URL(base).hostname;
const SSO_PATHS = /^\/(public|student\/idp|saml\/(?!singlelogout)|guardian\/home\.html$)/i;

/** Asks PowerSchool from THIS machine whether the cookies are live. Returns idle seconds, or null if rejected. */
async function checkFromHere(jsessionid: string, psaid: string): Promise<number | null> {
  const res = await fetch(`${base}/ws/session/seconds-remaining?_=${Date.now()}`, {
    headers: { cookie: `JSESSIONID=${jsessionid}; psaid=${psaid}`, "user-agent": CHROME_UA, accept: "application/json, text/plain, */*", referer: `${base}/guardian/home.html` },
    redirect: "manual",
  }).catch(() => null);
  if (!res || res.status !== 200) return null;
  const j = (await res.json().catch(() => null)) as { Seconds?: { value?: number } } | null;
  return typeof j?.Seconds?.value === "number" ? j.Seconds.value : null;
}

async function main() {
  mkdirSync(path.resolve(o.profile), { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.resolve(o.profile), { headless: false, viewport: { width: 1200, height: 850 }, userAgent: undefined });
  let loggedIn = false;
  // While signing in, only the PowerSchool login pages are allowed on its host; afterwards the read-only allowlist applies.
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname !== host) return route.continue();
    if (/logoff|logout|singlelogout|[?&]ac=/i.test(u.pathname + u.search)) return route.abort("blockedbyclient");
    if (!loggedIn && (SSO_PATHS.test(u.pathname) || u.pathname === "/" || /\.(js|css|png|svg|ico|woff2?)$/i.test(u.pathname) || /^\/(admin\/javascript|scripts|images)\//.test(u.pathname))) return route.continue();
    try {
      assertAllowed(req.method(), req.url(), base);
      return route.continue();
    } catch {
      return route.abort("blockedbyclient");
    }
  });

  const page = ctx.pages()[0] ?? (await ctx.newPage());
  console.log("Opening PowerSchool. Sign in with SSO in the browser window...");
  await page.goto(`${base}/guardian/home.html`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  try {
    await page.waitForURL(/\/guardian\/home\.html/i, { timeout: o.timeoutMin * 60_000 });
  } catch {
    await ctx.close();
    fatal(`timed out after ${o.timeoutMin} minutes waiting for /guardian/home.html`);
  }
  loggedIn = true;
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);

  const cookies = await ctx.cookies(base);
  const jsessionid = cookies.find((c) => c.name === "JSESSIONID")?.value;
  const psaid = cookies.find((c) => c.name === "psaid")?.value;
  await ctx.close();
  if (!jsessionid || !psaid) fatal("signed in, but JSESSIONID/psaid were not found in the browser");
  console.log("Signed in. Extracted session cookies (values hidden).");
  const localSeconds = await checkFromHere(jsessionid!, psaid!);
  if (localSeconds === null) fatal("PowerSchool rejected the new cookies even from this PC. Sign out of PowerSchool in the browser window and run this again.");

  if (o.local) {
    const file = path.resolve(o.out);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ jsessionid, psaid, savedAt: new Date().toISOString() }), { mode: 0o600 });
    console.log(`Saved to ${path.relative(process.cwd(), file)}. The stdio server picks it up automatically.`);
  }
  if (server) {
    const res = await fetch(`${server}/session`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-session-secret": secret!, "user-agent": CHROME_UA },
      body: JSON.stringify({ jsessionid, psaid }),
    }).catch((e: Error) => fatal(`could not reach ${server}: ${e.message}`));
    const body = (await (res as Response).json().catch(() => ({}))) as { ok?: boolean; error?: string; seconds_remaining?: number };
    if ((res as Response).ok && body.ok) console.log(`Server accepted the session (${Math.round((body.seconds_remaining ?? 0) / 60)} min of idle time left).`);
    else if (/rejected these cookies/i.test(body.error ?? ""))
      fatal(
        "the server rejected the session, but the same cookies work from this PC. PowerSchool ties a session to the IP address that signed in, " +
          "so this PC and the server must reach PowerSchool from the same public IP. Turn off any VPN (e.g. Cloudflare WARP) for this login, " +
          `or exclude ${host} from it (warp-cli tunnel host add ${host}), then run this again.`,
      );
    else fatal(`server rejected the session: ${body.error ?? `HTTP ${(res as Response).status}`}`);
  }
}

main().catch((e) => fatal((e as Error).message));
