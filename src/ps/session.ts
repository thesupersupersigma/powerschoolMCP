import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

export interface Credentials {
  jsessionid: string;
  psaid: string;
}

// Real psaid values look like `<-V2->1234/5678/abc...<-V2->`, so `<` and `>` must be allowed.
// Still excludes whitespace, `;`, `,`, quotes and control chars so a value can't inject into the Cookie header.
export const CREDENTIAL_PATTERN = /^[A-Za-z0-9._\-~+/=<>]{8,512}$/;

export function validCredentials(c: Partial<Credentials> | null | undefined): c is Credentials {
  return !!c && typeof c.jsessionid === "string" && typeof c.psaid === "string" && CREDENTIAL_PATTERN.test(c.jsessionid) && CREDENTIAL_PATTERN.test(c.psaid);
}

/** Holds JSESSIONID + psaid in memory, optionally mirrored to a gitignored file (local mode). */
export class SessionStore {
  private creds: Credentials | null = null;
  private fileMtime = 0;
  expired = false;
  setAt: number | null = null;
  lastSeconds: number | null = null;
  lastSecondsAt: number | null = null;
  lastActivityAt: number | null = null;

  constructor(private readonly file?: string) {}

  get(): Credentials | null {
    this.refreshFromFile();
    return this.creds;
  }

  has(): boolean {
    return this.get() !== null && !this.expired;
  }

  set(c: Credentials, persist = true): void {
    this.creds = { jsessionid: c.jsessionid, psaid: c.psaid };
    this.expired = false;
    this.setAt = Date.now();
    this.lastSeconds = null;
    if (persist && this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ ...this.creds, savedAt: new Date().toISOString() }), { mode: 0o600 });
      this.fileMtime = statSync(this.file).mtimeMs;
    }
  }

  /** Adopts a rotated cookie value from a Set-Cookie header (same session, new id). */
  rotate(name: "jsessionid" | "psaid", value: string): void {
    if (!this.creds || !CREDENTIAL_PATTERN.test(value) || this.creds[name] === value) return;
    this.creds = { ...this.creds, [name]: value };
    if (this.file) {
      writeFileSync(this.file, JSON.stringify({ ...this.creds, savedAt: new Date().toISOString() }), { mode: 0o600 });
      this.fileMtime = statSync(this.file).mtimeMs;
    }
  }

  markExpired(): void {
    this.expired = true;
    this.lastSeconds = null;
  }

  noteActivity(): void {
    this.lastActivityAt = Date.now();
  }

  noteSeconds(n: number): void {
    this.lastSeconds = n;
    this.lastSecondsAt = Date.now();
  }

  clear(): void {
    this.creds = null;
    this.expired = false;
    this.lastSeconds = null;
    if (this.file && existsSync(this.file)) unlinkSync(this.file);
  }

  private refreshFromFile(): void {
    if (!this.file || !existsSync(this.file)) return;
    const mtime = statSync(this.file).mtimeMs;
    if (mtime === this.fileMtime) return;
    this.fileMtime = mtime;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<Credentials>;
      if (validCredentials(parsed) && (!this.creds || this.creds.jsessionid !== parsed.jsessionid || this.creds.psaid !== parsed.psaid)) {
        this.creds = { jsessionid: parsed.jsessionid, psaid: parsed.psaid };
        this.expired = false;
        this.setAt = Date.now();
      }
    } catch {
      /* unreadable file: keep what we have */
    }
  }
}

/** Fires `ping` every `minutes` while a live session exists. The ping must be a normal page request. */
export class KeepAlive {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly store: SessionStore,
    private readonly ping: () => Promise<unknown>,
    private readonly minutes: number,
    private readonly log: (msg: string) => void = () => undefined,
  ) {}

  start(): void {
    if (this.timer || this.minutes <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.minutes * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (!this.store.has()) return;
    try {
      await this.ping();
      this.log("keep-alive ok");
    } catch (e) {
      this.log(`keep-alive failed: ${(e as Error).name}`);
    }
  }
}
