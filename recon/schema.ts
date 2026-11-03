// Reduces recorded JSON traffic to type-only schemas (no values) so endpoint docs can be written without
// exposing grades, names, or IDs. Writes recon-output/schemas.json (gitignored) and prints a compact view.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const outDir = path.resolve(process.argv[2] ?? "recon-output");
const rawDir = path.join(outDir, "raw");

const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$|^\d{1,2}\/\d{1,2}\/\d{2,4}$/;

function typeOf(v: unknown): string {
  if (v === null) return "<null>";
  if (typeof v === "string") return DATE_RE.test(v) ? "<date>" : "<string>";
  if (typeof v === "number") return "<number>";
  if (typeof v === "boolean") return "<boolean>";
  return `<${typeof v}>`;
}

function merge(a: unknown, b: unknown): unknown {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (typeof a === "string" && typeof b === "string") {
    if (a === b) return a;
    const parts = new Set([...a.split("|"), ...b.split("|")]);
    return [...parts].sort().join("|");
  }
  if (Array.isArray(a) && Array.isArray(b)) return [merge(a[0], b[0])].filter((x) => x !== undefined);
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const out: Record<string, unknown> = { ...(a as object) };
    for (const [k, v] of Object.entries(b as object)) out[k] = merge(out[k], v);
    return out;
  }
  // Mixed kinds (e.g. object vs null): keep the structured side and note nullability.
  if (a === "<null>") return { "<nullable>": true, ...(typeof b === "object" ? (b as object) : { value: b }) };
  if (b === "<null>") return { "<nullable>": true, ...(typeof a === "object" ? (a as object) : { value: a }) };
  return { "<oneOf>": [a, b].map((x) => (typeof x === "string" ? x : Array.isArray(x) ? "<array>" : "<object>")) };
}

function schema(v: unknown): unknown {
  if (Array.isArray(v)) return [v.map(schema).reduce((acc, x) => merge(acc, x), undefined)].filter((x) => x !== undefined);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as object)) {
      const key = /^\d+$/.test(k) ? "<id>" : k; // objects keyed by numeric IDs
      out[key] = merge(out[key], schema(val));
    }
    return out;
  }
  return typeOf(v);
}

function normalizePath(p: string): string {
  return p.replace(/\/\d+(?=\/|$)/g, "/<id>");
}

function bodySchema(postData: string | null, contentType: string | undefined): unknown {
  if (!postData) return null;
  try {
    return schema(JSON.parse(postData));
  } catch {
    if (/x-www-form-urlencoded/i.test(contentType ?? "") || /^[\w%.-]+=/.test(postData)) {
      const out: Record<string, string> = {};
      for (const [k, v] of new URLSearchParams(postData)) out[k] = typeOf(/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
      return out;
    }
    return `<raw ${postData.length} chars>`;
  }
}

interface Agg {
  method: string;
  path: string;
  count: number;
  statuses: number[];
  query: Record<string, string>;
  requestContentType?: string;
  notableRequestHeaders: Record<string, string>;
  body: unknown;
  response: unknown;
  referrers: string[];
}

async function main(): Promise<void> {
  const files = (await readdir(rawDir)).filter((f) => f.endsWith(".json")).sort();
  const agg = new Map<string, Agg>();
  for (const f of files) {
    const r = JSON.parse(await readFile(path.join(rawDir, f), "utf8"));
    if (!/json/i.test(r.contentType) || /\/ws\/i18n\//.test(r.url)) continue;
    const u = new URL(r.url);
    const key = `${r.method} ${normalizePath(u.pathname)}`;
    const a: Agg = agg.get(key) ?? {
      method: r.method, path: normalizePath(u.pathname), count: 0, statuses: [], query: {},
      notableRequestHeaders: {}, body: undefined, response: undefined, referrers: [],
    };
    a.count++;
    if (!a.statuses.includes(r.status)) a.statuses.push(r.status);
    for (const [k, v] of u.searchParams) a.query[k] = typeOf(/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
    const h = r.requestHeaders as Record<string, string>;
    a.requestContentType = h["content-type"] ?? a.requestContentType;
    for (const [k, v] of Object.entries(h)) {
      if (/^(x-|accept$|content-type$)/i.test(k) && !/cookie|token|csrf/i.test(k)) a.notableRequestHeaders[k] = v;
      else if (/token|csrf/i.test(k)) a.notableRequestHeaders[k] = "<redacted>";
    }
    a.body = merge(a.body, bodySchema(r.postData, h["content-type"]));
    if (r.bodyJson !== undefined) a.response = merge(a.response, schema(r.bodyJson));
    const ref = h["referer"] ? new URL(h["referer"]).pathname : undefined;
    if (ref && !a.referrers.includes(ref)) a.referrers.push(ref);
    agg.set(key, a);
  }
  const list = [...agg.values()].sort((x, y) => x.path.localeCompare(y.path));
  await writeFile(path.join(outDir, "schemas.json"), JSON.stringify(list, null, 2), "utf8");
  for (const a of list) {
    console.log(`\n### ${a.method} ${a.path}  (n=${a.count}, status=${a.statuses.join(",")}, from=${a.referrers.join(",")})`);
    if (Object.keys(a.query).length) console.log("query:", JSON.stringify(a.query));
    console.log("reqHeaders:", JSON.stringify(a.notableRequestHeaders));
    if (a.body) console.log("body:", JSON.stringify(a.body));
    console.log("response:", JSON.stringify(a.response));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
