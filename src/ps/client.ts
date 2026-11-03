import { assertAllowed } from "./allowlist.js";
import { BotChallengeError, PsError, SessionExpiredError } from "./errors.js";
import type { Credentials, SessionStore } from "./session.js";

export const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

export interface ClientOptions {
  baseUrl: string;
  store: SessionStore;
  fetchImpl?: typeof fetch;
  minIntervalMs?: number;
  userAgent?: string;
  sleep?: (ms: number) => Promise<void>;
}

interface RequestOptions {
  body?: string;
  contentType?: string;
  accept: string;
  expect: "json" | "html";
  creds?: Credentials;
  xhr?: boolean;
  /** Path for the Referer header. PowerSchool returns 400 on /ws/xte/assignment/lookup without one. */
  refererPath?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True if a redirect target means "you are logged out". */
function isLoginRedirect(location: string | null, base: URL): boolean {
  if (!location) return true;
  try {
    const p = new URL(location, base).pathname.toLowerCase();
    return p.startsWith("/public") || p.includes("login") || p.includes("/idp") || p === "/";
  } catch {
    return true;
  }
}

export class PsClient {
  readonly baseUrl: string;
  private readonly store: SessionStore;
  private readonly fetchImpl: typeof fetch;
  private readonly minInterval: number;
  private readonly ua: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private chain: Promise<void> = Promise.resolve();
  private last = 0;

  constructor(o: ClientOptions) {
    this.baseUrl = o.baseUrl.replace(/\/+$/, "");
    this.store = o.store;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.minInterval = o.minIntervalMs ?? 1000;
    this.ua = o.userAgent ?? CHROME_UA;
    this.sleep = o.sleep ?? defaultSleep;
  }

  getHtml(path: string): Promise<string> {
    return this.request("GET", path, { accept: "text/html,application/xhtml+xml", expect: "html" });
  }

  getJson<T>(path: string, creds?: Credentials): Promise<T> {
    return this.request("GET", path, { accept: "application/json, text/plain, */*", expect: "json", creds }).then((t) => parseJson<T>(t));
  }

  postJson<T>(path: string, body: unknown): Promise<T> {
    return this.request("POST", path, {
      accept: "application/json, text/plain, */*",
      expect: "json",
      contentType: "application/json;charset=UTF-8",
      body: JSON.stringify(body),
      refererPath: "/guardian/scores.html",
    }).then((t) => parseJson<T>(t));
  }

  postForm<T>(path: string, params: Record<string, string>): Promise<T> {
    return this.request("POST", path, {
      accept: "application/json, text/javascript, */*; q=0.01",
      expect: "json",
      contentType: "application/x-www-form-urlencoded; charset=UTF-8",
      body: new URLSearchParams(params).toString(),
      xhr: true,
    }).then((t) => parseJson<T>(t));
  }

  /** Reads the idle timeout. Does not extend the session. Pass creds to validate a candidate session without storing it. */
  async secondsRemaining(creds?: Credentials): Promise<number> {
    const j = await this.getJson<{ Seconds?: { value?: number } }>(`/ws/session/seconds-remaining?_=${Date.now()}`, creds);
    const v = j?.Seconds?.value;
    if (typeof v !== "number") throw new PsError("Unexpected seconds-remaining response");
    if (!creds) this.store.noteSeconds(v);
    return v;
  }

  /** A normal page request: this is what resets the idle timer (verified; seconds-remaining alone does not). */
  async keepAlive(): Promise<void> {
    await this.getHtml("/guardian/home.html");
  }

  private async throttle(): Promise<void> {
    const prev = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((r) => (release = r));
    try {
      await prev;
      const wait = this.last + this.minInterval - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.last = Date.now();
    } finally {
      release();
    }
  }

  private async request(method: "GET" | "POST", path: string, o: RequestOptions): Promise<string> {
    const url = assertAllowed(method, path, this.baseUrl);
    const creds = o.creds ?? this.store.get();
    if (!creds) throw new SessionExpiredError();
    if (!o.creds && this.store.expired) throw new SessionExpiredError();

    const headers: Record<string, string> = {
      cookie: `JSESSIONID=${creds.jsessionid}; psaid=${creds.psaid}`,
      "user-agent": this.ua,
      accept: o.accept,
      // Same-origin Referer like the browser sends; required by some endpoints (verified: assignment/lookup 400s without it).
      referer: new URL(o.refererPath ?? "/guardian/home.html", url).toString(),
    };
    if (o.contentType) headers["content-type"] = o.contentType;
    if (o.xhr) headers["x-requested-with"] = "XMLHttpRequest";

    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.throttle();
      try {
        res = await this.fetchImpl(url, { method, headers, body: o.body, redirect: "manual" });
        break;
      } catch (e) {
        if (attempt === 1) {
          const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
          throw new PsError(`Network error talking to PowerSchool (${code})`);
        }
      }
    }
    if (!res) throw new PsError("Network error talking to PowerSchool");

    const expire = (): never => {
      if (!o.creds) this.store.markExpired();
      throw new SessionExpiredError();
    };

    if (res.status === 401) return expire();
    if (res.status >= 300 && res.status < 400) {
      if (isLoginRedirect(res.headers.get("location"), new URL(this.baseUrl))) return expire();
      throw new PsError(`Unexpected redirect from ${url.pathname}`, res.status);
    }
    if (res.status === 403) throw new BotChallengeError();
    const text = await res.text();
    if (/_Incapsula_Resource|Incapsula incident/i.test(text)) throw new BotChallengeError();
    if (!res.ok) throw new PsError(`PowerSchool returned HTTP ${res.status} for ${url.pathname}`, res.status);

    if (!o.creds) {
      this.adoptRotatedCookies(res);
      this.store.noteActivity();
    }
    const ct = res.headers.get("content-type") ?? "";
    if (o.expect === "json" && /text\/html/i.test(ct)) {
      if (/\/public\/|Student and Parent Sign In|name="account"|id="LoginForm"/i.test(text)) return expire();
      throw new PsError(`Expected JSON from ${url.pathname} but got HTML`, res.status);
    }
    return text;
  }

  private adoptRotatedCookies(res: Response): void {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const sc of list) {
      const [pair] = sc.split(";");
      const i = pair.indexOf("=");
      if (i < 0) continue;
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (name === "JSESSIONID") this.store.rotate("jsessionid", value);
      else if (name === "psaid") this.store.rotate("psaid", value);
    }
  }
}

function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PsError("PowerSchool returned a non-JSON body where JSON was expected");
  }
}
