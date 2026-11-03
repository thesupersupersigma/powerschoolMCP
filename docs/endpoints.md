# PowerSchool guardian portal endpoints (recon)

Host: `https://<PS_HOST>`. Recorded on 2026-11-03 with `recon/run.ts` (46 GET page navigations, 669 JSON/HTML responses).
Every value is shown as a type placeholder. Identifiers, grades, and names are `<redacted>`.

Placeholders: `<string>`, `<number>`, `<boolean>`, `<date>`, `<redacted>`. Many numbers come back as strings in
the plugin endpoints, so `"<string>"` is used there on purpose.

## Identifier glossary

| Name | Where it comes from | Used by |
|---|---|---|
| `frn` (section) | `scores.html` links on `home.html` (`a[href*="scores.html"]`). 11 digits: a `004` (CC table) prefix plus an internal record id. The remainder matches neither the `ccid_` row id nor the section id (verified 0/30) | `scores.html`, `teacherinfo.html`, `attendancedates.html` |
| `studentFRN` | `data-ng-init` on `scores.html`. It is `001` + student `dcid` | Angular scores component |
| student `dcid` | `students.json` â†’ `dcid` | `student_ids` in `/ws/xte/assignment/lookup` and `studentDcid` in the plugin endpoints |
| `section_id` | `scores.html` â†’ `[data-sectionid]` attribute. **Not derivable from `frn`**, so loading the HTML page once per section is required | `/ws/xte/assignment/lookup`, `/ws/xte/section/id/<id>/setting_enabled/` |
| `fg` / store code | Home grid column headers: `P1`, `E1`, `S1`, `P2`, `E2`, `S2` (progress, exam, semester) | `scores.html`, lookup `store_codes` |
| `schoolid` | `scores.html` link query | `scores.html` |
| `ccid` | `home.html` row id `tr#ccid_<redacted>` | row identity only |

---

## JSON data endpoints

### POST `/ws/xte/assignment/lookup` â˜… core data

Gets assignments and scores for one section/student. Called by the Angular component on `scores.html` once per page load.

- Query: `_=<number>` (cache-buster timestamp, optional)
- Headers: `Content-Type: application/json;charset=UTF-8`, `Accept: application/json, text/plain, */*`. No CSRF/XSRF header is required (a plain replay succeeds).
- Auth: `JSESSIONID` + `psaid` cookies. JSESSIONID alone returns `401` JSON.
- Body, two observed modes:

```jsonc
// Mode A â€“ date range (fg = P1/S1 links that carry begdate/enddate)
{
  "section_ids": [<number>],   // scores.html [data-sectionid]
  "student_ids": [<number>],   // student dcid
  "start_date": "<date>",      // yyyy-M-d (no zero padding), from begdate
  "end_date":   "<date>"       // yyyy-M-d / yyyy-MM-dd, from enddate
}
// Mode B â€“ stored grade term (fg = E1/S2 links without begdate/enddate)
{
  "section_ids": [<number>],
  "student_ids": [<number>],
  "store_codes": ["<string>"]  // e.g. "E1", "S2"
}
```

Mode B returned an empty array for every exam/future term observed, so assignment data comes from Mode A.

- Response: an array with one element per assignment.

```jsonc
[
  {
    "_name": "assignment",
    "_id": <number>,
    "assignmentid": <number>,
    "hasstandards": <boolean>,
    "standardscoringmethod": "<string>",          // observed: "GradeScale"
    "$breach_mitigation": "<string>",             // random padding (BREACH defense); ignore
    "_assignmentsections": [
      {
        "_name": "assignmentsection",
        "_id": <number>,
        "assignmentsectionid": <number>,
        "sectionsdcid": <number>,
        "name": "<string>",                       // assignment title
        "description": "<string>",
        "duedate": "<date>",                      // yyyy-MM-dd
        "scoretype": "<string>",                  // POINTS | PERCENT | COLLECTED
        "scoreentrypoints": <number>,
        "totalpointvalue": <number>,
        "weight": <number>,                       // per-assignment multiplier
        "iscountedinfinalgrade": <boolean>,
        "isscorespublish": <boolean>,
        "isscoringneeded": <boolean>,
        "_assignmentcategoryassociations": [
          {
            "_name": "assignmentcategoryassoc",
            "_id": <number>,
            "assignmentcategoryassocid": <number>,
            "isprimary": <boolean>,
            "_teachercategory": { "_name": "teachercategory", "name": "<string>", "color": "<string>" }
          }
        ],
        "_assignmentscores": [                    // missing/empty when not yet scored
          {
            "_name": "assignmentscore",
            "studentsdcid": <number>,
            "scorepoints": <number>,
            "scorepercent": <number>,
            "scorelettergrade": "<string>",
            "actualscoreentered": "<string>",
            "actualscorekind": "<string>",        // observed: REAL_SCORE (absent for some)
            "scoreentrydate": "<date>",
            "whenmodified": "<date>",
            "iscollected": <boolean>,
            "islate": <boolean>,
            "ismissing": <boolean>,
            "isabsent": <boolean>,
            "isexempt": <boolean>,
            "isincomplete": <boolean>,
            "authoredbyuc": <boolean>,
            "_assignmentscorecomment": { "_name": "assignmentscorecomment", "commentvalue": "<string>" }
          }
        ]
      }
    ]
  }
]
```

Category weights are **not** included. Only the category name and color are.

### GET `/ws/xte/section/id/<redacted>/setting_enabled/`

Per-section gradebook settings, fetched by `scores.html`.

- Query: `_=<number>` (cache-buster)
- Response:

```json
{
  "isMultiCategoryAllowed": "<boolean>",
  "isMultiCategoryEditable": "<boolean>",
  "isLimitCategoryEnabled": "<boolean>",
  "isLimitCategoryEditable": "<boolean>",
  "isMinimumAssignmentEnabled": "<boolean>",
  "isMinimumAssignmentEditable": "<boolean>",
  "minimumAssignmentValue": "<number>"
}
```

### GET `/ws/session/seconds-remaining`

Found in `/scripts/keep-alive.js` rather than through crawling, and probed once with a GET.

- Query: `_=<number>` (cache-buster)
- Response: `{ "Seconds": { "uid": "<string>", "value": <number> } }`, where `value` is the number of seconds until idle timeout.
- Related (not called): `GET /ws/session/last-hit?seconds=<number>` extends the session (used by the page's keep-alive), and `/ws/session/is-sso-user` returned 405 for GET.

### GET `/ws/i18n/messageKeys`, `/ws/i18n/formats`, `/ws/i18n/messageKeys/formats`

UI localization strings and date/number formats. These are not student data and are not needed by the MCP.

### Attendance Monitor plugin (`/guardian/mba_attendance_monitor/...`)

This is a third-party plugin used by `guardian_dashboard.html`. Every request is `POST` with
`Content-Type: application/x-www-form-urlencoded; charset=UTF-8` and `X-Requested-With: XMLHttpRequest`.
JSESSIONID alone gets a `302 â†’ /public/home.html`. JSESSIONID + psaid works.

Common form body (the "dashboard filter"):

| Param | Type | Meaning |
|---|---|---|
| `studentDcid` | `<number>` | student dcid (from `students.json`) |
| `schoolDcid` | `<number>` | school dcid |
| `termDcid` | `<number>` | term dcid (from `terms.json`) |
| `termFilterMode` | `<string>` | term vs date-range filtering |
| `dateRangeStart` / `dateRangeStop` | `<date>` | filter window |
| `dailyMinutesRequired` | `<number>` | plugin setting |
| `trackAttendanceSubmissions` | `<string>` | plugin setting |
| `pmMode` | `<string>` | period/meeting mode |

#### POST `.../json/students/students.json`

- Body: empty
- Response: `[{ "dcid": "<string>", "id": "<string>", "student_number": "<redacted>", "lastfirst": "<redacted>", "schoolid": "<string>", "grade_level": "<string>", "dob": "<redacted>", "school_name": "<string>", "school_abbreviation": "<string>", "guardian_access": "<string>", "student_access": "<string>", "access_id": "<redacted>" }]`
- This lists every student on the guardian account (2 observed), which makes it the best student-discovery source.

#### POST `.../json/powerschool/terms.json`

- Body: `term=<string>` (observed: `curyear`)
- Response: `[{ "dcid": "<string>", "id": "<string>", "name": "<string>", "abbreviation": "<string>", "firstday": "<date>", "lastday": "<date>", "yearid": "<string>", "noofdays": "<string>", "schoolid": "<string>", "termsinyear": "<string>", "portion": "<string>", "isyearrec": "<string>", "portion_name": "<string>" }]`

#### POST `.../json/powerschool/student/attendance.json` â˜… attendance records

- Body: dashboard filter plus `code_category1=<string>` and `presenceStatus=<string>`
- Response: `[{ "dcid": "<string>", "studentid": "<string>", "schoolid": "<string>", "att_date": "<date>", "attendance_codeid": "<string>", "att_code": "<string>", "presence_status_cd": "<string>", "periodid": "<string>", "period_name": "<string>", "period_sort_order": "<string>", "course_name": "<string>", "course_number": "<string>", "expression": "<string>", "ce_codes": "<string>" }]`

#### POST `.../json/dashboard/student/attAdaAdm.json`

- Body: dashboard filter
- Response: `[{ "studentid": "<string>", "schoolid": "<string>", "calendardate": "<date>", "attendancevalue": "<string>", "membershipvalue": "<string>" }]`, one row per day (daily ADA/ADM)

#### POST `.../json/dashboard/student/adaAdmExc.json`

- Same as `attAdaAdm.json`, with the addition of `"ce_code": "<string>"` (excused/exception code)

#### POST `.../json/dashboard/student/pmBySection.json`

- Response: `[{ "chartLabel": "<string>", "chartSort": "<string>", "requiredMinutes": "<string>", "reportedMinutes": "<string>", "remainingMinutes": "<string>", "percentage": "<string>" }]` (minutes present by section)

#### POST `.../json/dashboard/student/pmOnTrack.json`

- Response: `[{ "monthLabel": "<string>", "monthSort": "<string>", "requiredMinutes": "<string>", "reportedMinutes": "<string>", "averageMinutes": "<string>", "percentage": "<string>" }]`

#### POST `.../json/settings/plugin_settings.json`

- Body: empty. Response: `[{ "id": "<string>", "name": "<string>", "value": "<string>", "use_district_setting": "<string>", "school_dcid": "<string>" }]`. Plugin configuration.

#### POST `/guardian/mbaAlerts/api/dispatch.json?ep=alert_types`

- Body: `school_numbers=<number>`. Response: `[]` (no alerts configured). Not needed.

---

## HTML-only pages (no JSON behind them)

These pages are server-rendered. The data has to be scraped (cheerio) from a GET with the same cookies.

| Page | Query params | Data | Key selectors |
|---|---|---|---|
| `/guardian/home.html` | none | Current grades for every class and reporting term, plus absence/tardy totals | `table.linkDescList.grid`; class rows are `tr[id^="ccid_"]`; header columns `Exp \| Last Week(5) \| This Week(5) \| Course \| P1 \| E1 \| S1 \| P2 \| E2 \| S2 \| Absences \| Tardies`; course/teacher in `td.table-element-text-align-start` (teacher link `teacherinfo.html`); grade cells `a[href^="scores.html"]` with text `<letter><percent>` or `[ i ]` when there's no grade; `td.notInSession` for future terms; absences/tardies `a[href^="attendancedates.html"]`; final row text "Attendance Totals" |
| `/guardian/scores.html` | `frn`, `begdate` (MM/DD/YYYY), `enddate`, `fg`, `schoolid` | Section header and parameters for the XHR | `table.linkDescList` (Course, Teacher, Expression, Term, Final Grade); `[data-pss-student-assignment-scores]` with `data-sectionid`, `data-termid`, `data-schoolid`; `[data-ng-init]` holds `studentFRN`, `beginningDate`, `endingDate`, `storecode`, `isStored` |
| `/guardian/termgrades.html` | none, `termid`+`schoolid`, or `histyearid` | Grade history: stored final grades per term | Year/term links `a[href*="termgrades.html"]`; data `table.grid` with column groups `<Term> \| Course \| Grade \| % \| Cit \| Hrs` (for example S1 and S2 side by side); an empty term shows the row "There are no term gradesâ€¦" |
| `/guardian/myschedule.html` | none | Weekly bell schedule | `table#tableStudentSchedMatrix.gridSched`; day headers `Monday<date>`â€¦; class blocks `td.scheduleClass<N>`, with breaks in `td.scheduleBreakTick` |
| `/guardian/myschedulematrix.html` | none | Period Ã— day matrix (course, teacher, room, term) | `table#schedMatrixTable`; header `Day \| Terms \| 1..8` |
| `/guardian/attendance.html` | none | Meeting attendance by course Ã— week | `table.grid`; columns `Course \| Expression \| <week ranges>`; cell codes such as `P`, `TDY`, `MED`, `UNX`, `UNV`, `-`, `.` (the legend is on the page) |
| `/guardian/attendancedates.html` | `frn`, `codes` (`*abs` or `*tar`), `term`, `mode` (twice) | Dates of absences or tardies for one course | `table.grid` |
| `/guardian/attendancedatesall.html` | same as above | Absence/tardy dates across all courses | per-course `h2` headings followed by date lists |
| `/guardian/teachercomments.html` | `fg`, `showdropped` | Teacher comments per course for a reporting term | `table.grid.linkDescList`; columns `Exp. \| Course # \| Course \| Teacher \| Comment` |
| `/guardian/mba_attendance_monitor/guardian_dashboard.html` | none | Shell for the plugin JSON above | n/a |

## Not found / not present

- **GPA**: no endpoint, and no "GPA" text on any visited page.
- No `/ws/xte` endpoint was seen for home grades, schedule, or grade history. Those pages are server-rendered.
- Not visited because of the per-path cap: 8 additional `attendancedates.html`, 3 `termgrades.html`, and 1 `teachercomments.html` variants. They are the same templates with different parameters.
