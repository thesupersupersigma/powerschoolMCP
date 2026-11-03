import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { TtlCache } from "./ps/cache.js";
import { PsClient } from "./ps/client.js";
import { SessionExpiredError } from "./ps/errors.js";
import { KeepAlive, SessionStore, validCredentials } from "./ps/session.js";
import { PsService } from "./ps/service.js";
import { registerTools } from "./tools/index.js";

export const VERSION = "1.0.0";

export interface AppConfig {
  baseUrl: string;
  defaultStudent?: string;
  cacheSec: number;
  keepAliveMin: number;
  /** Local mode: mirror credentials to this file so `ps-login --local` and the stdio server share them. */
  sessionFile?: string;
  minIntervalMs?: number;
}

export interface App {
  ps: PsService;
  store: SessionStore;
  client: PsClient;
  keepAlive: KeepAlive;
  buildServer(): McpServer;
}

export function createApp(cfg: AppConfig, fetchImpl?: typeof fetch): App {
  const store = new SessionStore(cfg.sessionFile);
  const client = new PsClient({ baseUrl: cfg.baseUrl, store, fetchImpl, minIntervalMs: cfg.minIntervalMs });
  const ps = new PsService({ client, store, cache: new TtlCache(cfg.cacheSec * 1000), defaultStudent: cfg.defaultStudent });
  const keepAlive = new KeepAlive(store, () => client.keepAlive(), cfg.keepAliveMin, (m) => console.error(`[ps] ${m}`));
  const buildServer = () => {
    const server = new McpServer(
      { name: "powerschool", version: VERSION },
      {
        instructions:
          "Read-only access to a student's PowerSchool guardian portal. Call session_status first; if it says logged out, tell the user to run ps-login on their PC. " +
          "Use get_grades for current grades, get_class_scores or get_missing for assignments, what_if_grade for what-if math, and get_attendance, get_schedule, get_grade_history, get_teacher_comments for the rest. " +
          "estimate_gpa is only an estimate, never the official GPA. Do not guess grades: only report what the tools return.",
      },
    );
    registerTools({ server, ps });
    return server;
  };
  return { ps, store, client, keepAlive, buildServer };
}

export async function runStdio(app: App): Promise<void> {
  app.keepAlive.start();
  await app.buildServer().connect(new StdioServerTransport());
  console.error(`powerschool-mcp ${VERSION} running on stdio`);
}

export interface HttpConfig {
  port: number;
  host: string;
  mcpSecret: string;
  pushSecret: string;
}

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const MAX_BODY = 16 * 1024;

function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }).end(JSON.stringify(body));

export function createHttpServer(app: App, cfg: HttpConfig): Server {
  // Crude brute-force guard on the secret-protected routes.
  const fails = new Map<string, { n: number; until: number }>();
  const ip = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?").split(",")[0].trim();
  const blocked = (req: IncomingMessage) => (fails.get(ip(req))?.until ?? 0) > Date.now();
  const noteFail = (req: IncomingMessage) => {
    const k = ip(req);
    const f = fails.get(k) ?? { n: 0, until: 0 };
    f.n++;
    if (f.n >= 10) {
      f.until = Date.now() + 5 * 60_000;
      f.n = 0;
    }
    fails.set(k, f);
  };

  const handlePush = async (req: IncomingMessage, res: ServerResponse) => {
    if (blocked(req)) return json(res, 429, { ok: false, error: "too many attempts" });
    const given = String(req.headers["x-session-secret"] ?? "");
    if (!given || !safeEqual(given, cfg.pushSecret)) {
      noteFail(req);
      return json(res, 401, { ok: false, error: "unauthorized" });
    }
    let parsed: { jsessionid?: unknown; psaid?: unknown };
    try {
      parsed = JSON.parse(await readBody(req));
    } catch (e) {
      return json(res, (e as { status?: number }).status ?? 400, { ok: false, error: "bad request" });
    }
    const creds = { jsessionid: parsed.jsessionid, psaid: parsed.psaid } as { jsessionid: string; psaid: string };
    if (!validCredentials(creds)) return json(res, 400, { ok: false, error: "invalid credentials format" });
    try {
      const seconds = await app.client.secondsRemaining(creds);
      app.store.set(creds, false);
      app.keepAlive.start();
      return json(res, 200, { ok: true, seconds_remaining: seconds });
    } catch (e) {
      if (e instanceof SessionExpiredError) return json(res, 200, { ok: false, error: "PowerSchool rejected these cookies (expired or incomplete)" });
      return json(res, 200, { ok: false, error: "could not validate the session against PowerSchool" });
    }
  };

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    try {
      const raw = await readBody(req, 1024 * 1024);
      const body = raw ? JSON.parse(raw) : undefined;
      const server = app.buildServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      console.error("mcp request failed:", (e as Error).message);
      if (!res.headersSent) json(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Bad request" }, id: null });
    }
  };

  const mcpPath = `/mcp/${cfg.mcpSecret}`;
  return createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0].replace(/\/+$/, "") || "/";
    if (path === "/health") return void res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    if (path === "/session") {
      if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
      return void handlePush(req, res);
    }
    if (path.startsWith("/mcp/")) {
      if (blocked(req)) return void res.writeHead(429).end();
      if (!safeEqual(path, mcpPath)) {
        noteFail(req);
        return void res.writeHead(404).end();
      }
      return void handleMcp(req, res);
    }
    res.writeHead(404).end();
  });
}

export function startHttp(app: App, cfg: HttpConfig): Promise<Server> {
  const server = createHttpServer(app, cfg);
  return new Promise((resolve) => {
    server.listen(cfg.port, cfg.host, () => {
      console.error(`powerschool-mcp ${VERSION} HTTP on http://${cfg.host}:${cfg.port}  (MCP at /mcp/<MCP_SECRET>, session push at POST /session, GET /health)`);
      resolve(server);
    });
  });
}
