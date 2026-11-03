import { describe, expect, it, vi } from "vitest";
import { PsClient } from "../src/ps/client.js";
import { AllowlistError, SessionExpiredError, BotChallengeError } from "../src/ps/errors.js";
import { SessionStore, KeepAlive, validCredentials } from "../src/ps/session.js";

const BASE = "https://ps.example.test";
const CREDS = { jsessionid: "FAKEJSESSION1234567890", psaid: "fakepsaid-1234567890" };

function make(fetchImpl: typeof fetch, opts: { creds?: boolean; interval?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  const store = new SessionStore();
  if (opts.creds !== false) store.set(CREDS);
  const client = new PsClient({ baseUrl: BASE, store, fetchImpl, minIntervalMs: opts.interval ?? 0, sleep: opts.sleep ?? (async () => undefined) });
  return { store, client };
}
const res = (status: number, body = "", headers: Record<string, string> = {}) => new Response(body, { status, headers });

describe("session expiry detection", () => {
  it("treats HTTP 401 as an expired session and marks the store", async () => {
    const { client, store } = make(async () => res(401, "{}", { "content-type": "application/json" }));
    await expect(client.postJson("/ws/xte/assignment/lookup", {})).rejects.toBeInstanceOf(SessionExpiredError);
    expect(store.expired).toBe(true);
    expect(store.has()).toBe(false);
  });
  it("treats 302 to /public/home.html as expired (HTML page)", async () => {
    const { client, store } = make(async () => res(302, "", { location: "/public/home.html" }));
    await expect(client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(SessionExpiredError);
    expect(store.expired).toBe(true);
  });
  it("treats 302 to /public/home.html as expired (plugin JSON)", async () => {
    const { client } = make(async () => res(302, "", { location: "https://ps.example.test/public/home.html" }));
    await expect(client.postForm("/guardian/mba_attendance_monitor/json/students/students.json", {})).rejects.toBeInstanceOf(SessionExpiredError);
  });
  it("detects a login page returned as 200 HTML on a JSON endpoint", async () => {
    const { client } = make(async () => res(200, "<html>... /public/ ...</html>", { "content-type": "text/html" }));
    await expect(client.getJson("/ws/session/seconds-remaining")).rejects.toBeInstanceOf(SessionExpiredError);
  });
  it("does not call the network when there is no session", async () => {
    const f = vi.fn();
    const { client } = make(f as unknown as typeof fetch, { creds: false });
    await expect(client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(SessionExpiredError);
    expect(f).not.toHaveBeenCalled();
  });
  it("short-circuits once expired without another request", async () => {
    const f = vi.fn(async () => res(401));
    const { client } = make(f as unknown as typeof fetch);
    await expect(client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(SessionExpiredError);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a validation attempt with candidate creds does not expire the stored session", async () => {
    const { client, store } = make(async () => res(401));
    await expect(client.secondsRemaining({ jsessionid: "OTHERCOOKIE123456", psaid: "otherpsaid123456" })).rejects.toBeInstanceOf(SessionExpiredError);
    expect(store.expired).toBe(false);
  });
  it("does not treat a bot challenge or other redirects as a plain expiry", async () => {
    const a = make(async () => res(403, "blocked"));
    await expect(a.client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(BotChallengeError);
    const b = make(async () => res(200, "<script src='/_Incapsula_Resource'>", { "content-type": "text/html" }));
    await expect(b.client.getHtml("/guardian/home.html")).rejects.toBeInstanceOf(BotChallengeError);
    const c = make(async () => res(302, "", { location: "/guardian/other.html" }));
    await expect(c.client.getHtml("/guardian/home.html")).rejects.toThrow(/redirect/);
    expect(c.store.expired).toBe(false);
  });
});

describe("client behaviour", () => {
  it("blocks disallowed requests BEFORE any network call", async () => {
    const f = vi.fn();
    const { client } = make(f as unknown as typeof fetch);
    await expect(client.getHtml("/guardian/mba_attendance_monitor/home.html?ac=logoff")).rejects.toBeInstanceOf(AllowlistError);
    await expect(client.getHtml("/guardian/requestform.html")).rejects.toBeInstanceOf(AllowlistError);
    await expect(client.getJson("/ws/session/last-hit?seconds=0")).rejects.toBeInstanceOf(AllowlistError);
    expect(f).not.toHaveBeenCalled();
  });
  it("sends only JSESSIONID and psaid with a Chrome user agent and never follows redirects", async () => {
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      const h = init?.headers as Record<string, string>;
      expect(h.cookie).toBe(`JSESSIONID=${CREDS.jsessionid}; psaid=${CREDS.psaid}`);
      expect(h["user-agent"]).toMatch(/Chrome\/\d+/);
      return res(200, "<html>ok</html>", { "content-type": "text/html" });
    });
    const { client } = make(f as unknown as typeof fetch);
    await expect(client.getHtml("/guardian/home.html")).resolves.toContain("ok");
  });
  it("retries once on a network error, then gives up", async () => {
    let n = 0;
    const flaky = make(async () => (++n === 1 ? Promise.reject(new TypeError("fetch failed")) : res(200, "fine", { "content-type": "text/html" })));
    await expect(flaky.client.getHtml("/guardian/home.html")).resolves.toBe("fine");
    expect(n).toBe(2);
    let m = 0;
    const dead = make(async () => { m++; throw new TypeError("fetch failed"); });
    await expect(dead.client.getHtml("/guardian/home.html")).rejects.toThrow(/Network error/);
    expect(m).toBe(2);
  });
  it("rate limits to one request per second", async () => {
    const waits: number[] = [];
    const { client } = make(async () => res(200, "{}", { "content-type": "application/json" }), { interval: 1000, sleep: async (ms) => void waits.push(ms) });
    await client.getHtml("/guardian/home.html");
    await client.getHtml("/guardian/home.html");
    await client.getHtml("/guardian/home.html");
    expect(waits.length).toBeGreaterThanOrEqual(2);
    expect(waits.every((w) => w > 0 && w <= 1000)).toBe(true);
  });
  it("adopts a rotated JSESSIONID", async () => {
    const { client, store } = make(async () => res(200, "ok", { "content-type": "text/html", "set-cookie": "JSESSIONID=ROTATEDSESSION123456; Path=/; HttpOnly" }));
    await client.getHtml("/guardian/home.html");
    expect(store.get()?.jsessionid).toBe("ROTATEDSESSION123456");
    expect(store.get()?.psaid).toBe(CREDS.psaid);
  });
  it("reads seconds-remaining", async () => {
    const { client, store } = make(async () => res(200, JSON.stringify({ Seconds: { value: 2345 } }), { "content-type": "application/json" }));
    await expect(client.secondsRemaining()).resolves.toBe(2345);
    expect(store.lastSeconds).toBe(2345);
  });
  it("keepAlive uses a plain page request, never last-hit", async () => {
    const urls: string[] = [];
    const { client } = make(async (u) => { urls.push(String(u)); return res(200, "ok", { "content-type": "text/html" }); });
    await client.keepAlive();
    expect(urls).toEqual([`${BASE}/guardian/home.html`]);
  });
});

describe("request headers", () => {
  it("sends a same-origin Referer (assignment/lookup returns 400 without one)", async () => {
    let h: Record<string, string> = {};
    const { client } = make((async (_u: unknown, init?: RequestInit) => { h = init?.headers as Record<string, string>; return res(200, "[]", { "content-type": "application/json" }); }) as typeof fetch);
    await client.postJson("/ws/xte/assignment/lookup", {});
    expect(h.referer).toBe(`${BASE}/guardian/scores.html`);
  });
});

describe("session store and keep-alive", () => {  it("validates credential shapes", () => {
    expect(validCredentials(CREDS)).toBe(true);
    expect(validCredentials({ jsessionid: "short", psaid: "x" })).toBe(false);
    expect(validCredentials({ jsessionid: "has space in it!!", psaid: CREDS.psaid })).toBe(false);
    expect(validCredentials(null)).toBe(false);
    // Real-world psaid shape (fake digits): wrapped in <-V2-> markers with slashes
    expect(validCredentials({ jsessionid: "0123456789ABCDEF0123456789ABCDEF", psaid: "<-V2->1111/22222222/3333333333abcDEFghiJKLmno<-V2->" })).toBe(true);
    // Header-injection characters stay rejected
    expect(validCredentials({ jsessionid: CREDS.jsessionid, psaid: "<-V2->abc;other=1<-V2->" })).toBe(false);
    expect(validCredentials({ jsessionid: CREDS.jsessionid, psaid: "<-V2->abc\r\nX: y<-V2->" })).toBe(false);
  });
  it("keep-alive pings only while a live session exists", async () => {
    const store = new SessionStore();
    const ping = vi.fn(async () => undefined);
    const ka = new KeepAlive(store, ping, 10);
    await ka.tick();
    expect(ping).not.toHaveBeenCalled();
    store.set(CREDS);
    await ka.tick();
    expect(ping).toHaveBeenCalledTimes(1);
    store.markExpired();
    await ka.tick();
    expect(ping).toHaveBeenCalledTimes(1);
  });
  it("keep-alive swallows errors", async () => {
    const store = new SessionStore();
    store.set(CREDS);
    const ka = new KeepAlive(store, async () => { throw new Error("boom"); }, 10);
    await expect(ka.tick()).resolves.toBeUndefined();
  });
});
