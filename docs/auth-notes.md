# Auth notes (recon)

Recorded 2026-11-03 against `https://<PS_HOST>`. Cookie values are never written to tracked files.

## Login flow

- `GET /` â†’ `/public/` â†’ district SAML SSO (IdP alias `IdAuto-SAML`, entered through `/student/idp`) â†’ `/guardian/home.html`.
- Login is manual in a headed Chromium. The persistent profile lives in `.auth/profile` (gitignored).
- **The persistent profile does not keep the PowerSchool session across runs.** The second recon run appeared to reach `home.html` within
  seconds, with no manual login. That suggests the IdP's own cookies in the profile were still valid and SSO
  re-authenticated silently. Confirm this before depending on it.
  `JSESSIONID`/`psaid` are session cookies, so they are dropped when the browser closes.

## Cookies observed (host `<PS_HOST>`)

| Cookie | HttpOnly | Expiry | Role |
|---|---|---|---|
| `JSESSIONID` | yes | session | Tomcat session id. Required |
| `psaid` | yes | session | PowerSchool auth token. **Required** |
| `currentSchool` | yes | session | selected school (UI) |
| `current_locale` | yes | session | locale (UI) |
| `apt.sid` / `apt.uid` | no | ~30 min / 1 yr | analytics (Pendo-style), not needed |
| `uiStateNav` / `uiStateCont` / `lastHref` | no | 1 day | UI state, not needed |

Imperva/Incapsula cookies (`visid_incap_*`, `incap_ses_*`) were **not present** in this session's cookie jar, and no
response carried `X-CDN`/`X-Iinfo` headers or `_Incapsula_Resource` markup.

## Plain Node `fetch` replay (`recon/auth-test.ts`)

Each request reused the recorded method, body, and non-browser headers. "Success" means HTTP 200, a JSON body, and the same
schema as the browser's response.

### `POST /ws/xte/assignment/lookup`

| Variant | Status | Result | Imperva signals |
|---|---|---|---|
| a) all cookies | 200 JSON | âœ… success | none |
| b) `JSESSIONID` + `psaid` | 200 JSON | âœ… success | none |
| c) `JSESSIONID` only | 401 JSON | âŒ unauthorized | none |
| d) b + real Chrome User-Agent | 200 JSON | âœ… success | none |

### `POST /guardian/mba_attendance_monitor/json/powerschool/student/attendance.json`

| Variant | Status | Result | Imperva signals |
|---|---|---|---|
| a) all cookies | 200 JSON | âœ… success | none |
| b) `JSESSIONID` + `psaid` | 200 JSON | âœ… success | none |
| c) `JSESSIONID` only | 302 â†’ `/public/home.html` | âŒ treated as logged out | none |
| d) b + real Chrome User-Agent | 200 JSON | âœ… success | none |

**Conclusion:** `JSESSIONID` + `psaid` is the minimum cookie set. The default Node `fetch` User-Agent (`node`) is accepted.
No CSRF token, `X-Requested-With`, Referer, or browser fingerprint was needed for `/ws/xte` (the plugin endpoints were
replayed with `X-Requested-With: XMLHttpRequest`, as recorded).

## Bot protection

- No Imperva challenge was seen during the crawl (46 page loads, 2 s apart, 669 responses) or during the 8 replayed fetches.
- Still worth handling defensively in the MCP: treat a `403`, an HTML body on a JSON endpoint, or `_Incapsula_Resource` /
  "Incapsula incident" markup as `bot_challenge` and tell the user to re-open the browser.

## Session lifetime and expiry hints

- `home.html` contains `<meta id="keep-alive-config" content="40">`, and `/scripts/keep-alive.js` reads that as the idle timeout
  in minutes (`t = content * 60`). **Idle timeout â‰ˆ 40 min.**
- `GET /ws/session/seconds-remaining` â†’ `{ "Seconds": { "value": <number> } }` reported about 36.6 min left, 4 min after the last
  page hit. That fits a 40-minute idle window. Calling it does **not** seem to reset the timer (keep-alive.js uses
  `/ws/session/last-hit?seconds=â€¦` for that).
- Session-expired indicators: `302 â†’ /public/home.html` (HTML pages and plugin JSON) or `401` (`/ws/xte`).

## Safety guard observations

- `context.route()` aborted 44 requests. All of them were `GET /images/img/icon-notifications.svg` (a harmless icon matched
  by the `notification` keyword).
- **The first recon run was logged out by navigation.** The Attendance Monitor page links to
  `/guardian/mba_attendance_monitor/home.html?ac=logoff`. Its URL did not match any of the original keywords, so it loaded,
  and it then started `POST /saml/SingleLogout/...`. The guard aborted that SAML POST, but the crawl had left PowerSchool
  by then, so the PowerSchool session was most likely ended server-side by the `ac=logoff` GET itself. The guard now also blocks `logoff`, `signout`, `singlelogout`, and any `?ac=`/`&ac=` query.
  The second run finished without logging out.
- The MCP must apply the same denylist to every URL it fetches.
