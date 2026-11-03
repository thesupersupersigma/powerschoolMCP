// Read-only allowlist for every request this project sends to PowerSchool.
// Anything that does not match a rule throws AllowlistError BEFORE any network call.
import { AllowlistError } from "./errors.js";

interface Rule {
  method: "GET" | "POST";
  path: RegExp;
  note: string;
}

export const RULES: readonly Rule[] = [
  { method: "GET", path: /^\/guardian\/(home|scores|termgrades|teachercomments)\.html$/, note: "guardian HTML pages (home also serves as the keep-alive request)" },
  { method: "GET", path: /^\/guardian\/myschedule[a-z]*\.html$/, note: "schedule pages" },
  { method: "GET", path: /^\/guardian\/attendance[a-z]*\.html$/, note: "attendance pages" },
  { method: "POST", path: /^\/ws\/xte\/assignment\/lookup$/, note: "assignment lookup (read-only POST used by the portal's own score pages)" },
  { method: "GET", path: /^\/ws\/xte\/section\/id\/\d{1,12}\/setting_enabled\/?$/, note: "gradebook settings for a section" },
  { method: "GET", path: /^\/ws\/session\/seconds-remaining$/, note: "idle timeout readout (does not extend the session)" },
  { method: "POST", path: /^\/guardian\/mba_attendance_monitor\/json\/[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)*\.json$/, note: "attendance plugin JSON (read-only POSTs)" },
];

// Case-insensitive substrings that are never allowed anywhere in a URL (path, query or fragment).
const HARD_DENY = /log[-_ ]?off|log[-_ ]?out|sign[-_ ]?out|sign[-_ ]?off|singlelogout|password/i;

function decodeFully(s: string): string {
  let cur = s;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      break;
    }
  }
  return cur;
}

/** Validates a request and returns the parsed URL. Throws AllowlistError if it is not allowed. */
export function assertAllowed(method: string, input: string, baseUrl: string): URL {
  const m = method.toUpperCase();
  let base: URL;
  let url: URL;
  try {
    base = new URL(baseUrl);
    url = new URL(input, base);
  } catch {
    throw new AllowlistError("Blocked: URL could not be parsed");
  }
  const shown = `${m} ${url.pathname}`;
  if (url.origin !== base.origin) throw new AllowlistError(`Blocked: ${url.origin} is not the PowerSchool host`);
  if (url.username || url.password) throw new AllowlistError("Blocked: credentials in URL");

  const probe = `${decodeFully(url.pathname + url.search + url.hash)} ${decodeFully(input)}`;
  if (HARD_DENY.test(probe)) throw new AllowlistError(`Blocked: ${shown} contains a logout/password keyword`);
  for (const key of url.searchParams.keys()) {
    if (key.toLowerCase() === "ac") throw new AllowlistError(`Blocked: ${shown} has an ac= query parameter`);
  }
  if (/[?&;]ac=/i.test(probe)) throw new AllowlistError(`Blocked: ${shown} has an ac= parameter`);

  if (url.pathname.includes("%") || url.pathname.includes(";")) throw new AllowlistError(`Blocked: ${shown} has an encoded or parameterised path`);
  if (!RULES.some((r) => r.method === m && r.path.test(url.pathname))) {
    throw new AllowlistError(`Blocked: ${shown} is not on the read-only allowlist`);
  }
  return url;
}

export function isAllowed(method: string, input: string, baseUrl: string): boolean {
  try {
    assertAllowed(method, input, baseUrl);
    return true;
  } catch {
    return false;
  }
}
