#!/usr/bin/env node
import { parseArgs } from "node:util";
import path from "node:path";
import { createApp, runStdio, startHttp, VERSION } from "./server.js";

const HELP = `powerschool-mcp ${VERSION} - read-only PowerSchool MCP server

Usage:
  powerschool-mcp [options]          Run over stdio (Claude Desktop / Claude Code)
  powerschool-mcp --http [options]   Run as an HTTP server (claude.ai connector, Coolify)

Options (each also settable by env var):
  --url <url>            PowerSchool base URL                                   [PS_BASE_URL]
  --student <s>          Default student (name or index)                        [PS_DEFAULT_STUDENT]
  --keepalive-min <n>    Minutes between keep-alive page hits (0 = off, def 10) [PS_KEEPALIVE_MIN]
  --cache-sec <n>        Cache TTL in seconds (default 300)                     [PS_CACHE_SEC]
  --session-file <path>  stdio mode: credentials file (default .auth/session.json)
  --http                 Serve MCP over Streamable HTTP instead of stdio
  --port <n>             HTTP port (default 3417)                               [PORT]
  --host <addr>          HTTP bind address (default 127.0.0.1)                  [HOST]
  --secret <s>           HTTP: endpoint becomes /mcp/<secret> (>=24 chars)      [MCP_SECRET]
  --push-secret <s>      HTTP: secret for POST /session (>=24 chars)            [SESSION_PUSH_SECRET]
  -v, --version   -h, --help
`;

const { values: a } = parseArgs({
  options: {
    url: { type: "string" }, student: { type: "string" }, "keepalive-min": { type: "string" }, "cache-sec": { type: "string" },
    "session-file": { type: "string" }, http: { type: "boolean" }, port: { type: "string" }, host: { type: "string" },
    secret: { type: "string" }, "push-secret": { type: "string" }, version: { type: "boolean", short: "v" }, help: { type: "boolean", short: "h" },
  },
});

const die = (m: string): never => {
  console.error(`powershell-mcp: ${m}\nRun with --help for usage.`.replace("powershell-mcp", "powerschool-mcp"));
  process.exit(1);
};

if (a.help) { process.stdout.write(HELP); process.exit(0); }
if (a.version) { process.stdout.write(VERSION + "\n"); process.exit(0); }

const env = process.env;
const baseUrl = (a.url ?? env.PS_BASE_URL ?? "").trim();
if (!/^https:\/\/[^/\s]+$/.test(baseUrl.replace(/\/+$/, ""))) die("PS_BASE_URL must be set to an https URL, e.g. https://ps.example.org");

const num = (v: string | undefined, d: number): number => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) die(`invalid number: ${v}`);
  return n;
};

const http = a.http === true;
const app = createApp({
  baseUrl: baseUrl.replace(/\/+$/, ""),
  defaultStudent: a.student ?? env.PS_DEFAULT_STUDENT,
  cacheSec: num(a["cache-sec"] ?? env.PS_CACHE_SEC, 300),
  keepAliveMin: num(a["keepalive-min"] ?? env.PS_KEEPALIVE_MIN, 10),
  sessionFile: http ? undefined : path.resolve(a["session-file"] ?? ".auth/session.json"),
});

async function main() {
  if (!http) return runStdio(app);
  const mcpSecret = a.secret ?? env.MCP_SECRET ?? "";
  const pushSecret = a["push-secret"] ?? env.SESSION_PUSH_SECRET ?? "";
  if (mcpSecret.length < 24) die("HTTP mode needs MCP_SECRET of at least 24 chars (try: openssl rand -hex 24)");
  if (pushSecret.length < 24) die("HTTP mode needs SESSION_PUSH_SECRET of at least 24 chars (try: openssl rand -hex 24)");
  if (mcpSecret === pushSecret) die("MCP_SECRET and SESSION_PUSH_SECRET must be different values");
  await startHttp(app, { port: num(a.port ?? env.PORT, 3417), host: a.host ?? env.HOST ?? "127.0.0.1", mcpSecret, pushSecret });
}

main().catch((e) => die((e as Error)?.message ?? String(e)));
