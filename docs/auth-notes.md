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


## Phase 2 / Step 0 findings (guarded re-check, 2026-11-03)

All requests in this step went through an allowlist (`recon/guard.ts` for the browser, a 3-rule allowlist for Node `fetch`).
Nothing was aborted except analytics, the plugin's own `dispatch.json` pings, and the epp redirect helper.

### 1. Student switching: not observable on this account

- `#students-list` on `home.html` is an empty `<div>` (no children, also at runtime after the page settled). There is no tab bar,
  dropdown, or link, and no `selectstudent`, `studentid`, or similar query parameter appears on any recorded guardian link.
- The Attendance Monitor `students.json` returns an array of **two** entries, but the second one is an **empty object** (zero keys).
  Only one student is actually populated, and every `scores.html` page of the crawl carried the same single `studentFRN`.
- Conclusion: the portal only renders a student switcher when more than one student is fully visible to the login. Here the
  second entry is empty (probably an unlinked or access-restricted record), so the switching URL/endpoint could not be discovered.
  Whether a switch changes server-side session state is therefore **unknown**.
- Decision: the MCP treats the student list as the populated entries of `students.json`. A `student` argument that does not match
  the active student returns a clear error instead of guessing a switch URL. The allowlist has no student-switch rule, and
  one should only be added after the real mechanism is observed with a login that shows a switcher.

### 2. Keep-alive

- `keep-alive.js` has three calls: `GET /ws/session/seconds-remaining` (poll), `PUT /ws/session/last-hit?seconds=<n>` (the portal's
  own "stay signed in"), and `POST /ws/session/is-sso-user`.
- **`seconds-remaining` only reports.** Polled every ~9 s for 2 minutes, the value dropped by exactly the elapsed time every time.
- **A normal page request resets the idle timer.** The value dropped 45 s during an idle window, then a plain
  `GET /guardian/home.html` with the two cookies brought it back to the full timeout (about 40 min).
- `PUT last-hit` sent from the browser (same-origin, `Accept` + `X-Requested-With`, no body) returned 200 and reset the timer.
  The same call from Node `fetch` returned **400** with four header and body variants, so it is not used.
- Decision: the keep-alive request is `GET /guardian/home.html` (every 10 min by default). `seconds-remaining` is used for status only.

### 3. psaid revival

- While the original session was alive, a request with `psaid` only, or `psaid` plus a bogus `JSESSIONID`, returned 200 and the
  server issued a **new `JSESSIONID`** (which worked together with that `psaid`). So `psaid` identifies the live session
  and `JSESSIONID` can be re-issued.
- After the original session had died (an early-expiry run, see below), the same `psaid`-only and `psaid` + bogus requests got
  `302 -> /public/home.html`, and the newly issued `JSESSIONID` still got 401. **`psaid` does not revive an expired session.**
- Decision: the client adopts any `Set-Cookie: JSESSIONID` rotation, but an expired session always means re-running `ps-login`.
- One run lost its session within 60 s of login for an unknown reason. It overlapped an interrupted earlier run that had
  also logged in as the same user, so a newer login may invalidate an older one. This was not proven. Avoid parallel logins.
