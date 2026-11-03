import { describe, expect, it } from "vitest";
import { assertAllowed, isAllowed } from "../src/ps/allowlist.js";
import { AllowlistError } from "../src/ps/errors.js";

const BASE = "https://ps.example.test";
const ok = (m: string, p: string) => expect(isAllowed(m, p, BASE), `${m} ${p} should be allowed`).toBe(true);
const no = (m: string, p: string) => expect(isAllowed(m, p, BASE), `${m} ${p} should be blocked`).toBe(false);

describe("allowlist: hard rejects", () => {
  it("rejects the exact URL that logged the Phase 1 crawl out", () => {
    expect(() => assertAllowed("GET", "/guardian/mba_attendance_monitor/home.html?ac=logoff", BASE)).toThrow(AllowlistError);
    expect(() => assertAllowed("GET", `${BASE}/guardian/mba_attendance_monitor/home.html?ac=logoff`, BASE)).toThrow(AllowlistError);
  });
  it("rejects any ac= parameter, even on an otherwise allowed page", () => {
    no("GET", "/guardian/home.html?ac=anything");
    no("GET", "/guardian/home.html?x=1&ac=2");
    no("GET", "/guardian/home.html?AC=logoff");
    no("GET", "/guardian/scores.html?frn=1&fg=S1;ac=x");
  });
  it.each(["logout", "logoff", "signout", "signoff", "singlelogout", "password", "Log-Out", "sign_out"])("rejects keyword %s anywhere in the URL", (kw) => {
    no("GET", `/guardian/home.html?x=${kw}`);
    no("GET", `/guardian/${kw}.html`);
    no("GET", `/guardian/home.html#${kw}`);
  });
  it("rejects encoded and double-encoded variants", () => {
    no("GET", "/guardian/home.html?ac%3Dlogoff");
    no("GET", "/guardian/home.html?x=%6Cogoff");
    no("GET", "/guardian/home.html?x=%256Cogout");
    no("GET", "/guardian/%68ome.html");
  });
  it("rejects password pages and SAML single logout", () => {
    no("GET", "/guardian/changepassword.html");
    no("POST", "/saml/SingleLogout/alias/IdAuto-SAML");
    no("POST", "/guardian/mba_attendance_monitor/json/password/reset.json");
  });
});

describe("allowlist: unknown things", () => {
  it("rejects unknown /ws/ paths", () => {
    no("GET", "/ws/session/last-hit?seconds=0");
    no("PUT", "/ws/session/last-hit?seconds=0");
    no("GET", "/ws/session/is-sso-user");
    no("POST", "/ws/session/is-sso-user");
    no("GET", "/ws/xte/assignment/delete");
    no("GET", "/ws/xte/section/id/abc/setting_enabled/");
    no("GET", "/ws/i18n/messageKeys");
  });
  it("rejects wrong methods", () => {
    no("POST", "/guardian/home.html");
    no("GET", "/ws/xte/assignment/lookup");
    no("GET", "/guardian/mba_attendance_monitor/json/students/students.json");
    for (const m of ["PUT", "DELETE", "PATCH"]) no(m, "/guardian/home.html");
  });
  it("rejects other guardian pages and plugin paths", () => {
    no("GET", "/guardian/requestform.html");
    no("GET", "/guardian/accountpreferences.html");
    no("GET", "/guardian/mba_attendance_monitor/home.html");
    no("POST", "/guardian/mba_attendance_monitor/api/dispatch.json");
    no("POST", "/guardian/mba_attendance_monitor/json/../home.html");
    no("GET", "/admin/home.html");
  });
  it("rejects other origins and credentials in the URL", () => {
    no("GET", "https://evil.example/guardian/home.html");
    no("GET", "http://ps.example.test/guardian/home.html");
    no("GET", "https://user:pw@ps.example.test/guardian/home.html");
    no("GET", "//evil.example/guardian/home.html");
  });
});

describe("allowlist: allowed requests", () => {
  it("allows the guardian HTML pages", () => {
    ok("GET", "/guardian/home.html");
    ok("GET", "/guardian/scores.html?frn=00400000001&begdate=08/04/2026&enddate=12/15/2026&fg=P1&schoolid=900");
    ok("GET", "/guardian/termgrades.html");
    ok("GET", "/guardian/termgrades.html?histyearid=34");
    ok("GET", "/guardian/termgrades.html?termid=3601&schoolid=900");
    ok("GET", "/guardian/myschedule.html");
    ok("GET", "/guardian/myschedulematrix.html");
    ok("GET", "/guardian/attendance.html");
    ok("GET", "/guardian/attendancedates.html?frn=1&codes=*abs&term=S1");
    ok("GET", "/guardian/teachercomments.html?fg=S1");
  });
  it("allows the JSON endpoints", () => {
    ok("POST", "/ws/xte/assignment/lookup?_=123");
    ok("GET", "/ws/xte/section/id/555001/setting_enabled/?_=1");
    ok("GET", "/ws/session/seconds-remaining?_=123");
    ok("POST", "/guardian/mba_attendance_monitor/json/students/students.json");
    ok("POST", "/guardian/mba_attendance_monitor/json/powerschool/student/attendance.json");
    ok("POST", "/guardian/mba_attendance_monitor/json/dashboard/student/attAdaAdm.json");
  });
  it("returns the parsed URL", () => {
    expect(assertAllowed("GET", "/guardian/home.html", BASE).href).toBe(`${BASE}/guardian/home.html`);
  });
});
