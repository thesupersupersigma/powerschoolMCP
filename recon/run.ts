// Phase 1 recon: records PowerSchool guardian-portal traffic while GET-navigating read-only pages.
// Never clicks or submits anything. All output goes to gitignored folders (.auth/, recon-output/).
import { chromium, type BrowserContext, type Request, type Response, type Route } from "playwright";
import { Command } from "commander";
import * as cheerio from "cheerio";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const HOST = process.env.PS_HOST ?? (() => { throw new Error("Set PS_HOST in .env (e.g. PS_HOST=ps.yourdistrict.org)"); })();
const BASE = `https://${HOST}`;
const PROFILE_DIR = path.resolve(".auth/profile");
const COOKIE_SNAPSHOT = path.resolve(".auth/cookies.json");
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// Required keywords plus session-ending variants seen in the wild (e.g. plugin "?ac=logoff", SAML SingleLogout).
const BLOCKED_URL_PATTERN =
  /logout|signoff|changepassword|password|accountpreferences|preferences|email|notification|delete|logoff|signout|log_out|singlelogout|[?&]ac=/i;
// Navigation-only denylist: pages that host write workflows, even though a GET itself is harmless.
const NAV_DENY_PATTERN = /requests\.html|register|forms|payment|fees|\.pdf(\?|$)/i;
// Max visits per pathname for non-scores pages so repetitive links (per-class attendance dates) don't eat the budget.
const MAX_VISITS_PER_PATH = 2;

const CATEGORY_PATTERNS: Array<[string, RegExp]> = [
  ["scores", /\/scores\.html/i],
  ["schedule", /schedule/i],
  ["grade-history", /termgrades|gradehistory|historical/i],
  ["attendance", /attendance|absen|tard/i],
  ["gpa", /gpa/i],
  ["comments", /teachercomments/i],
];

const CANDIDATE_PATHS = [
  "/guardian/myschedule.html",
  "/guardian/termgrades.html",
  "/guardian/attendance.html",
  "/guardian/mba_attendance_monitor/guardian_dashboard.html",
];

interface Options {
  headed: boolean;
  maxPages: number;
  delayMs: number;
  out: string;
}

interface RecordEntry {
  seq: number;
  file: string;
  method: string;
  url: string;
  status: number;
  contentType: string;
}

const program = new Command()
  .name("recon")
  .description("Record PowerSchool guardian-portal endpoints (read-only crawl)")
  .option("--headed", "run browser headed (default)", true)
  .option("--no-headed", "run browser headless")
  .option("--max-pages <n>", "max pages to navigate", (v) => parseInt(v, 10), 60)
  .option("--delay-ms <n>", "delay between navigations in ms", (v) => parseInt(v, 10), 2000)
  .option("--out <dir>", "output directory", "recon-output")
  .parse();

const opts = program.opts<Options>();
const outDir = path.resolve(opts.out);
const rawDir = path.join(outDir, "raw");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isPsHost(url: string): boolean {
  try {
    return new URL(url).hostname === HOST;
  } catch {
    return false;
  }
}

function stripHeaders(headers: Record<string, string>, drop: string[]): Record<string, string> {
  const lower = drop.map((d) => d.toLowerCase());
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !lower.includes(k.toLowerCase())));
}

function safeName(url: string): string {
  const u = new URL(url);
  return u.pathname.replace(/^\/+/, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "root";
}

function categorize(url: string): string | null {
  for (const [name, re] of CATEGORY_PATTERNS) if (re.test(url)) return name;
  return null;
}

async function main(): Promise<void> {
  await mkdir(rawDir, { recursive: true });
  await mkdir(PROFILE_DIR, { recursive: true });

  const context: BrowserContext = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: !opts.headed,
    viewport: { width: 1280, height: 900 },
  });

  const aborted: string[] = [];
  let loggedIn = false;
  // While the user is on the third-party SSO pages, the guard only covers the PowerSchool host so the
  // login flow itself is not broken. Once logged in, it applies to every request.
  await context.route("**/*", async (route: Route) => {
    const req = route.request();
    const url = req.url();
    if ((loggedIn || isPsHost(url)) && BLOCKED_URL_PATTERN.test(url)) {
      aborted.push(`${req.method()} ${url}`);
      console.warn(`[guard] ABORTED ${req.method()} ${url}`);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });

  const records: RecordEntry[] = [];
  const pendingWrites: Promise<unknown>[] = [];
  let seq = 0;

  const recordResponse = async (response: Response): Promise<void> => {
    const request: Request = response.request();
    if (!isPsHost(request.url())) return;
    const respHeaders = await response.allHeaders().catch(() => response.headers());
    const contentType = respHeaders["content-type"] ?? "";
    if (!/json|html/i.test(contentType)) return;

    const n = ++seq;
    const reqHeaders = await request.allHeaders().catch(() => request.headers());
    let body: string | null = null;
    try {
      body = await response.text();
    } catch {
      body = null; // redirects and evicted bodies have no text
    }
    let bodyJson: unknown = undefined;
    if (body && /json/i.test(contentType)) {
      try {
        bodyJson = JSON.parse(body);
      } catch {
        /* keep as text */
      }
    }

    const file = `${String(n).padStart(4, "0")}_${request.method()}_${safeName(request.url())}.json`;
    const entry = {
      seq: n,
      timestamp: new Date().toISOString(),
      resourceType: request.resourceType(),
      method: request.method(),
      url: request.url(),
      requestHeaders: stripHeaders(reqHeaders, ["cookie"]),
      postData: request.postData(),
      status: response.status(),
      statusText: response.statusText(),
      responseHeaders: stripHeaders(respHeaders, ["set-cookie"]),
      contentType,
      body: bodyJson !== undefined ? undefined : body,
      bodyJson,
    };
    records.push({ seq: n, file, method: request.method(), url: request.url(), status: response.status(), contentType });
    await writeFile(path.join(rawDir, file), JSON.stringify(entry, null, 2), "utf8");
  };

  context.on("response", (response) => {
    pendingWrites.push(recordResponse(response).catch((e) => console.error("[record] failed:", e)));
  });

  const page = context.pages()[0] ?? (await context.newPage());

  console.log(`Opening ${BASE}/ ...`);
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" }).catch((e) => console.warn("initial goto:", e.message));
  console.log("Log in via SSO in the browser window...");
  await page.waitForURL(/\/guardian\/home\.html/i, { timeout: LOGIN_TIMEOUT_MS });
  loggedIn = true;
  console.log("Login detected. Starting crawl.");
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);

  const visited = new Set<string>();
  const discovered = new Map<string, string>(); // url -> category
  let pagesVisited = 0;

  const extractLinks = (html: string, baseUrl: string): void => {
    const $ = cheerio.load(html);
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href");
      if (!href || /^(javascript:|mailto:|#)/i.test(href)) return;
      let abs: string;
      try {
        abs = new URL(href, baseUrl).toString().split("#")[0];
      } catch {
        return;
      }
      if (!isPsHost(abs) || BLOCKED_URL_PATTERN.test(abs) || NAV_DENY_PATTERN.test(abs)) return;
      const cat = categorize(abs);
      if (cat && !discovered.has(abs)) discovered.set(abs, cat);
    });
  };

  const pathVisits = new Map<string, number>();
  const visit = async (url: string, capPerPath = false): Promise<void> => {
    if (visited.has(url) || pagesVisited >= opts.maxPages) return;
    if (BLOCKED_URL_PATTERN.test(url) || NAV_DENY_PATTERN.test(url)) return;
    const pathname = new URL(url).pathname.toLowerCase();
    if (capPerPath && (pathVisits.get(pathname) ?? 0) >= MAX_VISITS_PER_PATH) return;
    pathVisits.set(pathname, (pathVisits.get(pathname) ?? 0) + 1);
    visited.add(url);
    pagesVisited++;
    console.log(`[${pagesVisited}/${opts.maxPages}] GET ${new URL(url).pathname}`);
    try {
      const resp = await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
      if (resp && resp.status() >= 400) console.warn(`  -> HTTP ${resp.status()}`);
      const landed = page.url();
      if (!isPsHost(landed) || /\/public\//i.test(new URL(landed).pathname)) {
        throw new Error(`Session appears to have expired (landed on ${new URL(landed).host}${new URL(landed).pathname})`);
      }
      extractLinks(await page.content(), landed);
    } catch (e) {
      const msg = (e as Error).message;
      console.warn(`  -> ${msg.split("\n")[0]}`);
      if (msg.includes("Session appears to have expired")) throw e;
    }
    await sleep(opts.delayMs);
  };

  const nonScores = () => [...discovered].filter(([, c]) => c !== "scores").map(([u]) => u);
  const scores = () => [...discovered].filter(([, c]) => c === "scores").map(([u]) => u);

  try {
    // 1. Home (grade overview) yields scores.html links for every class/term column plus attendance links.
    await visit(`${BASE}/guardian/home.html`);
    // 2. Every scores.html link (score XHRs fire on network idle). Highest-value pages go first.
    for (const u of scores()) await visit(u);
    // 3. Non-scores pages (capped per path), known candidates, then a second pass for newly found links.
    for (const u of nonScores()) await visit(u, true);
    for (const p of CANDIDATE_PATHS) await visit(`${BASE}${p}`, true);
    for (const u of nonScores()) await visit(u, true);
  } catch (e) {
    console.error(`Crawl stopped early: ${(e as Error).message}`);
  }

  const skipped = [...discovered.keys()].filter((u) => !visited.has(u));

  // Snapshot cookies into gitignored .auth/ so auth-test can reuse the live session.
  const cookies = await context.cookies(BASE);
  await writeFile(COOKIE_SNAPSHOT, JSON.stringify({ savedAt: new Date().toISOString(), cookies }, null, 2), "utf8");

  await Promise.allSettled(pendingWrites);
  await context.close();

  const manifest = {
    finishedAt: new Date().toISOString(),
    pagesVisited,
    visited: [...visited],
    discovered: Object.fromEntries(discovered),
    skippedDueToMaxPages: skipped,
    aborted,
    records: records.sort((a, b) => a.seq - b.seq),
  };
  await writeFile(path.join(outDir, "index.json"), JSON.stringify(manifest, null, 2), "utf8");

  const counts = new Map<string, { method: string; path: string; count: number; statuses: Set<number>; ct: string }>();
  for (const r of records) {
    const p = new URL(r.url).pathname;
    const key = `${r.method} ${p}`;
    const cur = counts.get(key) ?? { method: r.method, path: p, count: 0, statuses: new Set<number>(), ct: r.contentType.split(";")[0] };
    cur.count++;
    cur.statuses.add(r.status);
    counts.set(key, cur);
  }
  console.log("\n=== Unique endpoints (PowerSchool host, JSON/HTML) ===");
  console.table(
    [...counts.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((c) => ({ method: c.method, path: c.path, count: c.count, status: [...c.statuses].join(","), type: c.ct })),
  );
  console.log(`Pages visited: ${pagesVisited}; recorded responses: ${records.length}; not visited (max-pages / per-path cap): ${skipped.length}`);
  if (aborted.length) console.log(`Guard aborted ${aborted.length} request(s).`);
  console.log(`Raw output: ${rawDir}`);
}

main().catch((e) => {
  console.error("Recon failed:", e);
  process.exit(1);
});
