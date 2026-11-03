import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp, createHttpServer, type App } from "../src/server.js";
import { TOOL_NAMES } from "../src/tools/index.js";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const BASE = "https://ps.example.test";
const GOOD = { jsessionid: "GOODSESSION1234567890", psaid: "goodpsaid-1234567890" };
const MCP_SECRET = "m".repeat(32);
const PUSH_SECRET = "p".repeat(32);

const seen: string[] = [];
const mockFetch: typeof fetch = async (input, init) => {
  const u = new URL(String(input));
  const method = (init?.method ?? "GET").toUpperCase();
  seen.push(`${method} ${u.pathname}`);
  const cookie = String((init?.headers as Record<string, string>)?.cookie ?? "");
  if (!cookie.includes(`JSESSIONID=${GOOD.jsessionid}`) || !cookie.includes(`psaid=${GOOD.psaid}`)) return new Response("", { status: 302, headers: { location: "/public/home.html" } });
  const html = (b: string) => new Response(b, { status: 200, headers: { "content-type": "text/html" } });
  const js = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  const p = u.pathname;
  if (p === "/ws/session/seconds-remaining") return js({ Seconds: { value: 2400 } });
  if (p === "/guardian/home.html") return html(fx("home.html"));
  if (p === "/guardian/scores.html") return html(fx("scores.html"));
  if (p === "/guardian/termgrades.html") return html(u.search ? fx("termgrades-empty.html") : fx("termgrades.html"));
  if (p === "/guardian/myschedule.html") return html(fx("myschedule.html"));
  if (p === "/guardian/myschedulematrix.html") return html(fx("myschedulematrix.html"));
  if (p === "/guardian/attendance.html") return html(fx("attendance.html"));
  if (p === "/guardian/teachercomments.html") return html(fx("teachercomments.html"));
  if (p === "/ws/xte/assignment/lookup") return js(JSON.parse(fx("lookup.json")));
  if (p.endsWith("/students/students.json")) return js([{ dcid: "777001", lastfirst: "Testerson, Jamie", schoolid: "900", grade_level: "11" }, {}]);
  if (p.endsWith("/powerschool/terms.json")) return js([{ dcid: "3600", isyearrec: "1", firstday: "08/04/2026", lastday: "06/03/2027" }, {}]);
  if (p.endsWith("/settings/plugin_settings.json")) return js([{ school_dcid: "3" }]);
  if (p.endsWith("/powerschool/student/attendance.json")) {
    const body = String(init?.body ?? "");
    return js(body.includes("presenceStatus=Absent")
      ? [{ att_date: "09/15/2026", period_name: "1", course_name: "Fake Algebra II", att_code: "MED", presence_status_cd: "Absent", ce_codes: "Excused" }]
      : [{ att_date: "09/09/2026", period_name: "1", course_name: "Fake Algebra II", att_code: "TDY", presence_status_cd: "Present", ce_codes: "Tardy" }]);
  }
  return new Response("not mocked", { status: 404 });
};

let app: App;
let server: Server;
let url: string;

beforeAll(async () => {
  app = createApp({ baseUrl: BASE, cacheSec: 300, keepAliveMin: 0, minIntervalMs: 0 }, mockFetch);
  server = createHttpServer(app, { port: 0, host: "127.0.0.1", mcpSecret: MCP_SECRET, pushSecret: PUSH_SECRET });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const push = (secret: string | undefined, body: unknown) =>
  fetch(`${url}/session`, { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-session-secret": secret } : {}) }, body: JSON.stringify(body) });

describe("http routes", () => {
  it("GET /health is 200 with no PowerSchool session and no auth", async () => {
    expect(app.store.has()).toBe(false);
    const r = await fetch(`${url}/health`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("ok");
  });
  it("POST /session requires the push secret", async () => {
    expect((await push(undefined, GOOD)).status).toBe(401);
    expect((await push("wrong".repeat(8), GOOD)).status).toBe(401);
    expect((await fetch(`${url}/session`)).status).toBe(405);
  });
  it("POST /session validates the payload shape", async () => {
    expect((await push(PUSH_SECRET, { jsessionid: "x", psaid: "y" })).status).toBe(400);
    expect((await push(PUSH_SECRET, { nope: 1 })).status).toBe(400);
  });
  it("MCP route requires the secret path", async () => {
    expect((await fetch(`${url}/mcp/${"x".repeat(32)}`, { method: "POST", body: "{}" })).status).toBe(404);
    expect((await fetch(`${url}/mcp`, { method: "POST", body: "{}" })).status).toBe(404);
    expect((await fetch(`${url}/mcp/${MCP_SECRET}`)).status).toBe(405);
  });
  it("rejects cookies PowerSchool does not accept, without storing them", async () => {
    const r = await push(PUSH_SECRET, { jsessionid: "BADSESSION123456789", psaid: "badpsaid123456789" });
    expect(await r.json()).toMatchObject({ ok: false });
    expect(app.store.has()).toBe(false);
  });
});

describe("mcp over http", () => {
  let client: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0].text;
    return { isError: r.isError === true, text, json: r.isError ? null : JSON.parse(text) };
  };

  beforeAll(async () => {
    client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp/${MCP_SECRET}`)));
  });
  afterAll(() => client.close());

  it("lists all 11 tools, all read-only", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("reports logged out before any session exists and makes no PowerSchool call", async () => {
    seen.length = 0;
    const s = await call("session_status");
    expect(s.json).toMatchObject({ logged_in: false });
    expect(s.json.message).toMatch(/ps-login/);
    const g = await call("get_grades");
    expect(g.isError).toBe(true);
    expect(g.text).toMatch(/session_expired/);
    expect(seen).toEqual([]);
  });

  it("accepts a valid session via POST /session", async () => {
    const r = await push(PUSH_SECRET, GOOD);
    expect(await r.json()).toEqual({ ok: true, seconds_remaining: 2400 });
  });

  it("session_status and list_students", async () => {
    expect((await call("session_status")).json).toMatchObject({ logged_in: true, seconds_remaining: 2400, active_student: "Jamie Testerson" });
    const l = await call("list_students");
    expect(l.json).toEqual([{ index: 1, name: "Jamie Testerson", grade_level: "11", active: true }]);
    expect(l.text).not.toMatch(/777001/);
  });

  it("get_grades", async () => {
    const g = (await call("get_grades")).json;
    expect(g.student).toBe("Jamie Testerson");
    expect(g.classes[0]).toMatchObject({ class: "Fake Algebra II (F)", term: "P1", grade: "B", percent: 85, absences: 2, tardies: 1 });
    expect(g.classes[2]).toMatchObject({ graded: false });
  });

  it("student argument: unknown names fail clearly, known ones work", async () => {
    expect((await call("get_grades", { student: "Nobody Here" })).text).toMatch(/No student matches/);
    expect((await call("get_grades", { student: "jamie" })).isError).toBe(false);
    expect((await call("get_grades", { student: "1" })).isError).toBe(false);
  });

  it("get_class_scores resolves a fuzzy course through scores.html and the lookup POST", async () => {
    seen.length = 0;
    const r = (await call("get_class_scores", { course: "algebra" })).json;
    expect(r).toMatchObject({ class: "Fake Algebra II (F)", term: "P1", count: 7 });
    expect(r.assignments.find((a: { name: string }) => a.name === "Homework 4").status).toBe("missing");
    expect(seen).toContain("GET /guardian/scores.html");
    expect(seen).toContain("POST /ws/xte/assignment/lookup");
    seen.length = 0;
    await call("get_class_scores", { course: "1" });
    expect(seen).toEqual([]);
  });

  it("get_class_scores errors on unknown or ambiguous classes and unknown terms", async () => {
    expect((await call("get_class_scores", { course: "quantum" })).text).toMatch(/No class matches/);
    expect((await call("get_class_scores", { course: "fake" })).text).toMatch(/matches several/);
    expect((await call("get_class_scores", { course: "algebra", term: "Z9" })).text).toMatch(/Unknown term/);
  });

  it("get_missing", async () => {
    const m = (await call("get_missing")).json;
    expect(m.count).toBe(6); // the mock returns the same 2 flagged items for each of the 3 classes
    expect(m.items.map((i: { status: string }) => i.status).sort()).toEqual(["late", "late", "late", "missing", "missing", "missing"]);
  });

  it("what_if_grade states its assumptions", async () => {
    const r = (await call("what_if_grade", { course: "algebra", hypotheticals: [{ name: "Final", score: 90, points_possible: 100, category: "Tests" }] })).json;
    expect(r.before.points_percent).toBe(76.7);
    expect(r.after.points_percent).toBe(81.4);
    expect(r.assumptions.length).toBeGreaterThanOrEqual(3);
    expect(r.assumptions.join(" ")).toMatch(/Category weights are NOT exposed/);
    expect(r.warnings.join(" ")).toMatch(/category weighting/);
  });

  it("get_attendance (plugin)", async () => {
    const r = (await call("get_attendance")).json;
    expect(r).toMatchObject({ source: "attendance plugin", absences: 1, tardies: 1 });
    expect(r.absence_records[0]).toMatchObject({ date: "2026-09-15", code: "MED" });
    const limited = (await call("get_attendance", { from: "2026-09-10", to: "2026-09-30" })).json;
    expect(limited).toMatchObject({ absences: 1, tardies: 0 });
    expect((await call("get_attendance", { from: "garbage" })).isError).toBe(true);
  });

  it("get_schedule, get_grade_history, get_teacher_comments", async () => {
    expect((await call("get_schedule")).json.week[0].blocks[0].start).toBe("08:30");
    const h = (await call("get_grade_history")).json.history;
    expect(h[0]).toMatchObject({ group: "current" });
    expect(h[0].terms.map((t: { term: string }) => t.term)).toEqual(["S1", "S2"]);
    const c = (await call("get_teacher_comments")).json;
    expect(c).toMatchObject({ with_comments: 1 });
    expect((await call("get_teacher_comments", { term: "bad;term" })).isError).toBe(true);
  });

  it("estimate_gpa is labelled as an estimate", async () => {
    const e = (await call("estimate_gpa", { weighted: true })).json;
    expect(e).toMatchObject({ estimate_only: true, weighted: true, gpa: 3.8 });
    expect(e.disclaimer).toMatch(/not the official GPA/i);
  });

  it("never sent anything off the allowlist", () => {
    for (const s of seen) expect(s).not.toMatch(/logoff|logout|last-hit|[?&]ac=/i);
  });
});

describe("session expiry mid-flight", () => {
  it("reports session_expired and then status says logged out", async () => {
    app.store.set({ jsessionid: "STALESESSION123456789", psaid: GOOD.psaid }, false);
    const client = new Client({ name: "t2", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp/${MCP_SECRET}`)));
    const r = await client.callTool({ name: "get_missing", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toMatch(/ps-login/);
    const s = await client.callTool({ name: "session_status", arguments: {} });
    expect(JSON.parse((s.content as { text: string }[])[0].text)).toMatchObject({ logged_in: false });
    await client.close();
  });
});
