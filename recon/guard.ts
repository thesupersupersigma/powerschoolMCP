// Step 0 recon guard: an ALLOWLIST route guard for the Playwright profile.
// Once logged in, only the paths below are allowed on the PowerSchool host. Everything else is aborted and logged.
import type { BrowserContext, Route } from "playwright";

export const HARD_DENY = /logoff|logout|signout|signoff|singlelogout|password|[?&]ac=/i;

const PS_ALLOW: RegExp[] = [
  /^GET \/guardian\/home\.html(\?|$)/i,
  /^GET \/guardian\/scores\.html(\?|$)/i,
  /^GET \/guardian\/termgrades\.html(\?|$)/i,
  /^GET \/guardian\/myschedule[a-z]*\.html(\?|$)/i,
  /^GET \/guardian\/attendance[a-z]*\.html(\?|$)/i,
  /^GET \/guardian\/teachercomments\.html(\?|$)/i,
  /^POST \/ws\/xte\/assignment\/lookup(\?|$)/i,
  /^GET \/ws\/xte\/section\/id\/\d+\/setting_enabled\/?(\?|$)/i,
  /^POST \/guardian\/mba_attendance_monitor\/json\//i,
  /^GET \/ws\/session\/seconds-remaining(\?|$)/i,
  /^GET \/ws\/i18n\//i,
  /^GET \/(scripts|images|styles|css|js|fonts|assets|ws\/schema)\/[^?]*\.(js|css|png|svg|gif|jpe?g|woff2?|ttf|ico|html|json|map)(\?|$)/i,
  /^GET \/[^/?]+\.(png|ico|svg|jpe?g|gif)(\?|$)/i,
];

// Login-only paths, allowed only before a PowerSchool session exists (never SingleLogout).
const LOGIN_ALLOW: RegExp[] = [/^(GET|POST) \/(public|student\/idp|saml\/(?!singlelogout)|guardian\/home\.html)/i, /^GET \/$/];

export interface GuardOptions {
  host: string;
  extraAllow?: RegExp[];
  isLoggedIn: () => boolean;
}

export function installGuard(context: BrowserContext, opts: GuardOptions): { aborted: string[] } {
  const aborted: string[] = [];
  const log = new Set<string>();
  void context.route("**/*", async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const key = `${req.method()} ${u.pathname}${u.search}`;
    if (u.hostname !== opts.host) {
      // Third-party hosts: SSO during login, static assets only afterwards.
      const ok = !opts.isLoggedIn() || (req.method() === "GET" && /\.(js|css|png|svg|woff2?|ttf|ico|json)(\?|$)/i.test(u.pathname));
      if (ok) return route.continue();
      aborted.push(`${req.method()} ${u.hostname}${u.pathname}`);
      return route.abort("blockedbyclient");
    }
    let allowed = false;
    if (!HARD_DENY.test(key)) {
      const rules = [...PS_ALLOW, ...(opts.extraAllow ?? []), ...(opts.isLoggedIn() ? [] : LOGIN_ALLOW)];
      allowed = rules.some((r) => r.test(key));
    }
    if (allowed) return route.continue();
    if (!log.has(key)) {
      log.add(key);
      console.warn(`[guard] ABORTED ${key}`);
    }
    aborted.push(key);
    return route.abort("blockedbyclient");
  });
  return { aborted };
}
