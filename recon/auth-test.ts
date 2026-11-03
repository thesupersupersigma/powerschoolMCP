// Phase 1 auth test: replays one recorded JSON data endpoint from plain Node fetch with different cookie sets.
// Cookie values are never printed; results are written only to the gitignored recon output folder.
import { chromium, type Cookie } from "playwright";
import { Command } from "commander";
import { readFile, readdir, writeFile, access } from "node:fs/promises";
import path from "node:path";

const HOST = process.env.PS_HOST ?? (() => { throw new Error("Set PS_HOST in .env (e.g. PS_HOST=ps.yourdistrict.org)"); })();
const BASE = `https://${HOST}`;
const PROFILE_DIR = path.resolve(".auth/profile");
const COOKIE_SNAPSHOT = path.resolve(".auth/cookies.json");
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const BLOCKED_URL_PATTERN =
  /logout|signoff|changepassword|password|accountpreferences|preferences|email|notification|delete/i;

// Headers the browser sets that would either leak browser identity or must be computed by fetch itself.
const DROP_REQ_HEADERS = new Set([
  "cookie", "host", "content-length", "connection", "accept-encoding", "user-agent",
  "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "sec-fetch-dest", "sec-fetch-mode",
  "sec-fetch-site", "sec-fetch-user", "upgrade-insecure-requests", "priority",
]);

interface RawRecord {
  seq: number;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  postData: string | null;
  status: number;
  contentType: string;
  bodyJson?: unknown;
}

interface VariantResult {
  variant: string;
  cookiesSent: string[];
  status: number | "error";
  contentType: string;
  location?: string;
  jsonParsed: boolean;
  shapeMatchesRecorded: boolean | null;
  impervaSignals: string[];
  success: boolean;
  note?: string;
}

const program = new Command()
  .name("auth-test")
  .description("Replay a recorded JSON endpoint from Node fetch with different cookie subsets")
  .option("--out <dir>", "recon output directory", "recon-output")
  .option("--endpoint <match>", "substring of the recorded URL path to replay (default: first /ws/ JSON endpoint)")
  .parse();
const opts = program.opts<{ out: string; endpoint?: string }>();
const outDir = path.resolve(opts.out);

const redact = (v: string) => (v ? `<redacted:${v.length} chars>` : "<empty>");

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function loadCookies(): Promise<{ cookies: Cookie[]; source: string }> {
  // Session cookies (JSESSIONID) are usually not persisted in the profile, so try the live profile first and
  // fall back to the snapshot recon/run.ts wrote at the end of its crawl.
  let fromProfile: Cookie[] = [];
  if (await exists(PROFILE_DIR)) {
    try {
      const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { headless: true });
      fromProfile = await ctx.cookies(BASE);
      await ctx.close();
    } catch (e) {
      console.warn(`Could not open profile (is the recon browser still running?): ${(e as Error).message.split("\n")[0]}`);
    }
  }
  if (fromProfile.some((c) => c.name === "JSESSIONID")) return { cookies: fromProfile, source: "persistent profile" };
  if (await exists(COOKIE_SNAPSHOT)) {
    const snap = JSON.parse(await readFile(COOKIE_SNAPSHOT, "utf8")) as { savedAt: string; cookies: Cookie[] };
    return { cookies: snap.cookies, source: `snapshot saved ${snap.savedAt}` };
  }
  return { cookies: fromProfile, source: "persistent profile (no JSESSIONID found)" };
}

async function pickEndpoint(): Promise<RawRecord> {
  const rawDir = path.join(outDir, "raw");
  const files = (await readdir(rawDir)).filter((f) => f.endsWith(".json")).sort();
  const records: RawRecord[] = [];
  for (const f of files) records.push(JSON.parse(await readFile(path.join(rawDir, f), "utf8")) as RawRecord);
  const json = records.filter(
    (r) => r.status === 200 && /json/i.test(r.contentType) && r.bodyJson !== undefined && !BLOCKED_URL_PATTERN.test(r.url),
  );
  const match = opts.endpoint
    ? json.find((r) => new URL(r.url).pathname.includes(opts.endpoint!))
    : json.find((r) => /\/ws\/xte\//i.test(r.url)) ?? json.find((r) => /\/ws\//i.test(r.url)) ?? json[0];
  if (!match) throw new Error(`No recorded 200 JSON endpoint found in ${rawDir}${opts.endpoint ? ` matching "${opts.endpoint}"` : ""}`);
  return match;
}

function shapeOf(v: unknown, depth = 0): string {
  if (Array.isArray(v)) return `[${v.length ? shapeOf(v[0], depth + 1) : ""}]`;
  if (v && typeof v === "object") {
    if (depth > 2) return "{â€¦}";
    return `{${Object.keys(v as object).sort().map((k) => `${k}:${shapeOf((v as Record<string, unknown>)[k], depth + 1)}`).join(",")}}`;
  }
  return typeof v;
}

function impervaSignals(status: number, headers: Headers, body: string): string[] {
  const s: string[] = [];
  if (status === 403) s.push("HTTP 403");
  if (/incapsula/i.test(headers.get("x-cdn") ?? "")) s.push("x-cdn: Incapsula (CDN marker only)");
  if (/_Incapsula_Resource/i.test(body)) s.push("_Incapsula_Resource script in body");
  if (/Incapsula incident|Request unsuccessful\. Incapsula/i.test(body)) s.push("Incapsula incident page");
  if (/<html/i.test(body) && /captcha|hcaptcha|recaptcha/i.test(body)) s.push("captcha markup in HTML");
  return s;
}

async function main(): Promise<void> {
  const record = await pickEndpoint();
  const { cookies, source } = await loadCookies();
  const endpointPath = new URL(record.url).pathname;

  console.log(`Endpoint: ${record.method} ${endpointPath} (recorded seq ${record.seq})`);
  console.log(`Cookies loaded from ${source}:`);
  for (const c of cookies) {
    const exp = c.expires > 0 ? new Date(c.expires * 1000).toISOString() : "session";
    console.log(`  ${c.name.padEnd(28)} ${redact(c.value).padEnd(24)} domain=${c.domain} httpOnly=${c.httpOnly} expires=${exp}`);
  }

  const baseHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(record.requestHeaders)) {
    if (!k.startsWith(":") && !DROP_REQ_HEADERS.has(k.toLowerCase())) baseHeaders[k] = v;
  }
  const recordedShape = shapeOf(record.bodyJson);

  const pick = (names: string[] | "all") => (names === "all" ? cookies : cookies.filter((c) => names.includes(c.name)));
  const variants: Array<{ name: string; cookies: Cookie[]; ua?: string }> = [
    { name: "a) all cookies", cookies: pick("all") },
    { name: "b) JSESSIONID + psaid", cookies: pick(["JSESSIONID", "psaid"]) },
    { name: "c) JSESSIONID only", cookies: pick(["JSESSIONID"]) },
    { name: "d) JSESSIONID + psaid + Chrome UA", cookies: pick(["JSESSIONID", "psaid"]), ua: CHROME_UA },
  ];

  const results: VariantResult[] = [];
  for (const v of variants) {
    const headers: Record<string, string> = { ...baseHeaders };
    if (v.ua) headers["user-agent"] = v.ua;
    headers["cookie"] = v.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const result: VariantResult = {
      variant: v.name,
      cookiesSent: v.cookies.map((c) => c.name),
      status: "error",
      contentType: "",
      jsonParsed: false,
      shapeMatchesRecorded: null,
      impervaSignals: [],
      success: false,
    };
    try {
      const res = await fetch(record.url, {
        method: record.method,
        headers,
        body: record.method === "GET" || record.method === "HEAD" ? undefined : record.postData ?? undefined,
        redirect: "manual",
      });
      const body = await res.text();
      result.status = res.status;
      result.contentType = res.headers.get("content-type") ?? "";
      const loc = res.headers.get("location");
      if (loc) result.location = new URL(loc, record.url).pathname;
      result.impervaSignals = impervaSignals(res.status, res.headers, body);
      try {
        const parsed = JSON.parse(body);
        result.jsonParsed = true;
        result.shapeMatchesRecorded = shapeOf(parsed) === recordedShape;
      } catch {
        result.jsonParsed = false;
      }
      result.success = res.status === 200 && result.jsonParsed && result.shapeMatchesRecorded === true;
      if (res.status === 200 && result.jsonParsed && !result.shapeMatchesRecorded) result.note = "JSON returned but shape differs from recorded response";
      if (!result.jsonParsed && /html/i.test(result.contentType)) result.note = "HTML returned (login page or challenge)";
    } catch (e) {
      result.note = (e as Error).message;
    }
    results.push(result);
    await new Promise((r) => setTimeout(r, 1500));
  }

  console.log("\n=== Auth test results ===");
  console.table(
    results.map((r) => ({
      variant: r.variant,
      status: r.status,
      type: r.contentType.split(";")[0],
      json: r.jsonParsed,
      shapeOK: r.shapeMatchesRecorded,
      success: r.success,
      imperva: r.impervaSignals.join("; ") || "-",
      note: r.note ?? (r.location ? `redirect -> ${r.location}` : ""),
    })),
  );

  await writeFile(
    path.join(outDir, "auth-test.json"),
    JSON.stringify({ ranAt: new Date().toISOString(), endpoint: `${record.method} ${endpointPath}`, cookieSource: source,
      cookieMeta: cookies.map((c) => ({ name: c.name, domain: c.domain, httpOnly: c.httpOnly, secure: c.secure,
        expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : "session" })), results }, null, 2),
    "utf8",
  );
}

main().catch((e) => {
  console.error("Auth test failed:", (e as Error).message);
  process.exit(1);
});
