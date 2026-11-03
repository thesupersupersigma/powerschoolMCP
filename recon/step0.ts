// Phase 2 / Step 0 recon: student switching, keep-alive, psaid revival. Allowlist-guarded, read-only.
// Output goes to recon-output/step0 (gitignored). Cookie/identifier values are never printed.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { installGuard, HARD_DENY } from "./guard.js";

const HOST = process.env.PS_HOST ?? (() => { throw new Error("Set PS_HOST in .env"); })();
const BASE = `https://${HOST}`;
const PROFILE_DIR = path.resolve(".auth/profile");
const OUT = path.resolve("recon-output/step0");
const phase = process.argv[2] ?? "dom";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Replace anything that could be a name/number/id with a placeholder shape.
const scrub = (s: string) => s.replace(/[A-Za-z]{2,}/g, (m) => (m.length > 3 ? "Aa" : m)).replace(/\d{3,}/g, "<n>");

// Node-side requests use their own tiny allowlist (same HARD_DENY as the browser guard).
const NODE_ALLOW = [
  /^GET \/ws\/session\/seconds-remaining(\?|$)/,
  /^PUT \/ws\/session\/last-hit\?seconds=\d+$/,
  /^GET \/guardian\/home\.html$/,
];
let lastReq = 0;
async function psFetch(method: string, pathAndQuery: string, cookie: string, extra: { headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
  if (HARD_DENY.test(pathAndQuery) && !/^PUT \/ws\/session\/last-hit/.test(`${method} ${pathAndQuery}`)) throw new Error("hard-denied");
  if (!NODE_ALLOW.some((r) => r.test(`${method} ${pathAndQuery}`))) throw new Error(`not allowlisted: ${method} ${pathAndQuery.split("?")[0]}`);
  const wait = 1100 - (Date.now() - lastReq);
  if (wait > 0) await sleep(wait);
  lastReq = Date.now();
  return fetch(BASE + pathAndQuery, { method, redirect: "manual", body: extra.body, headers: { cookie, accept: "application/json, text/html", "user-agent": CHROME_UA, ...extra.headers } });
}
const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

async function secs(cookie: string, tag: string): Promise<number | string> {
  const r = await psFetch("GET", `/ws/session/seconds-remaining?_=${Date.now()}`, cookie);
  const loc = r.headers.get("location");
  if (r.status !== 200) return `${tag}: status ${r.status}${loc ? ` -> ${new URL(loc, BASE).pathname}` : ""}`;
  const j = (await r.json()) as { Seconds?: { value?: number } };
  return j.Seconds?.value ?? "no-value";
}

async function sessionTests(ctx: import("playwright").BrowserContext, page: import("playwright").Page) {
  const out: string[] = [];
  const say = (s: string) => { out.push(s); console.log(s); };
  const sentHeaders: string[] = [];
  ctx.on("request", (r) => { if (r.url().includes("/ws/session/last-hit")) void r.allHeaders().then((h) => sentHeaders.push(`${r.method()} headers: ${Object.keys(h).filter((k) => !/^(cookie|user-agent|sec-|accept-|referer|origin|host|connection|priority)/.test(k)).join(",")}; postData=${r.postData() === null ? "null" : "set"}`)); });
  await page.goto("about:blank");
  const jar = new Map<string, string>();
  for (const c of await ctx.cookies(BASE)) if (c.name === "JSESSIONID" || c.name === "psaid") jar.set(c.name, c.value);
  const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const secs = async (): Promise<number> => {
    const r = await psFetch("GET", `/ws/session/seconds-remaining?_=${Date.now()}`, cookie);
    return Number(((await r.json()) as { Seconds: { value: number } }).Seconds.value);
  };

  say("== A: does a plain GET /guardian/home.html extend the session?");
  const a0 = await secs(); await sleep(45_000); const a1 = await secs();
  say(`idle 45s: ${a0} -> ${a1} (dropped ${a0 - a1}s)`);
  const hh = await psFetch("GET", "/guardian/home.html", cookie);
  say(`GET home.html -> ${hh.status}`);
  const a2 = await secs(); say(`after home.html: ${a2} (change ${a2 - a1 >= 0 ? "+" : ""}${a2 - a1}s)`);

  say("== B: the portal's own PUT, sent from the browser on a home.html page");
  await page.goto(`${BASE}/guardian/home.html`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
  await page.goto("about:blank");
  await page.goto(`${BASE}/guardian/home.html`, { waitUntil: "domcontentloaded" });
  await sleep(2000);
  const b0 = await secs(); await sleep(30_000); const b1 = await secs();
  say(`idle 30s: ${b0} -> ${b1}`);
  const res = await page.evaluate(async () => {
    const r = await fetch("/ws/session/last-hit?seconds=30", { method: "PUT", credentials: "include", headers: { Accept: "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest" } });
    return { status: r.status, ct: r.headers.get("content-type") };
  });
  say(`in-browser PUT last-hit -> ${res.status} (${res.ct})`);
  await sleep(1500);
  const b2 = await secs(); say(`after browser PUT: ${b2} (change ${b2 - b1 >= 0 ? "+" : ""}${b2 - b1}s)`);
  for (const h of sentHeaders) say(h);
  await writeFile(path.join(OUT, "session-tests3.txt"), out.join("\n"));
}
async function main() {
  await mkdir(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { headless: false, viewport: { width: 1280, height: 900 } });
  let loggedIn = false;
  const guard = installGuard(ctx, { host: HOST, isLoggedIn: () => loggedIn, extraAllow: [/^PUT \/ws\/session\/last-hit\?seconds=\d+$/] });
  const reqLog: string[] = [];
  ctx.on("request", (r) => {
    const u = new URL(r.url());
    if (u.hostname === HOST && !/\/(scripts|images|ws\/i18n)\//.test(u.pathname)) reqLog.push(`${r.method()} ${u.pathname}${u.search ? "?" + [...u.searchParams.keys()].join("&") : ""}`);
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`${BASE}/guardian/home.html`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
  console.log("Waiting for /guardian/home.html (log in via SSO if prompted)...");
  await page.waitForURL(/\/guardian\/home\.html/i, { timeout: 5 * 60_000 });
  loggedIn = true;
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
  await sleep(3000);

  if (phase === "dom") {
    const info = await page.evaluate(() => {
      const el = document.querySelector("#students-list");
      const clone = el?.cloneNode(true) as HTMLElement | undefined;
      return { html: clone?.outerHTML ?? null, hasChildren: !!el?.children.length };
    });
    const structure = info.html ? scrub(info.html) : null;
    await writeFile(path.join(OUT, "students-list.scrubbed.html"), structure ?? "(none)");
    await writeFile(path.join(OUT, "students-list.raw.html"), info.html ?? "(none)");
    console.log("students-list children:", info.hasChildren);
    console.log(structure?.slice(0, 3000));
    // Page-level hints: elements/handlers that mention students.
    const hints = await page.evaluate(() =>
      [...document.querySelectorAll("[id*=student i],[class*=student i],[data-student-id],[data-studentid]")]
        .slice(0, 25)
        .map((e) => `${e.tagName.toLowerCase()}#${e.id}.${(e.className as string).toString().slice(0, 60)}`),
    );
    console.log(hints);
  }

  if (phase === "session") await sessionTests(ctx, page);
  if (phase === "students") {
    const r = await page.evaluate(async () => {
      const x = await fetch("/guardian/mba_attendance_monitor/json/students/students.json", { method: "POST", credentials: "include", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" }, body: "" });
      const j = await x.json();
      const html = document.documentElement.outerHTML;
      return { status: x.status, shape: Array.isArray(j) ? j.map((o: Record<string, unknown>) => Object.keys(o).length) : typeof j, tabs: (html.match(/selectstudent|studentSwitch|student-tab|students-list/gi) ?? []).length, listKids: document.querySelector("#students-list")?.children.length ?? -1, frnCount: new Set(html.match(/frn=001\d+/g) ?? []).size };
    });
    console.log(JSON.stringify(r));
  }

  await writeFile(path.join(OUT, `requests-${phase}.txt`), reqLog.join("\n"));
  await writeFile(path.join(OUT, `aborted-${phase}.txt`), guard.aborted.join("\n"));
  console.log("done. aborted:", guard.aborted.length);
  await ctx.close();
}

main().catch((e) => { console.error(e); process.exit(1); });




