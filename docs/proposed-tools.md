# Proposed MCP tools (read-only)

All tools send GET requests, or the same read-only POST lookups the portal's own pages send, using `JSESSIONID` + `psaid`.
Each request goes through the URL denylist (see [auth-notes.md](./auth-notes.md)). See [endpoints.md](./endpoints.md) for schemas.

Legend: **JSON** = backed by a JSON endpoint Â· **HTML** = needs cheerio scraping Â· **Derived** = computed locally.

| Tool | Backing | Source |
|---|---|---|
| `session_status` | JSON | `GET /ws/session/seconds-remaining` |
| `get_grades` | **HTML** | `/guardian/home.html` |
| `get_class_scores(course, term?)` | HTML + JSON | `home.html` â†’ `scores.html` â†’ `POST /ws/xte/assignment/lookup` |
| `get_attendance` | JSON (+ HTML fallback) | plugin `attendance.json`, `attAdaAdm.json`; `attendance.html` |
| `get_schedule` | **HTML** | `/guardian/myschedulematrix.html`, `/guardian/myschedule.html` |
| `get_grade_history` | **HTML** | `/guardian/termgrades.html` |
| `get_gpa` | **None** (Derived) | computed from `termgrades.html` |
| `what_if_grade` | Derived | `get_class_scores` data |

Possible extras: `list_students` (plugin `students.json`) and `get_teacher_comments` (HTML `teachercomments.html`).

---

## `session_status`
- `GET /ws/session/seconds-remaining` â†’ `{ Seconds: { value } }`.
- Return `{ loggedIn, secondsRemaining, idleTimeoutMinutes: 40 }`. A `401`/`302 â†’ /public/` response means logged out.
- This call must **not** use `/ws/session/last-hit`, which extends the session.

## `get_grades` â€” âš  HTML scraping
- No JSON endpoint exists. Scrape `/guardian/home.html`:
  - rows: `table.linkDescList.grid tr[id^="ccid_"]`
  - term columns: header row `th` text (`P1, E1, S1, P2, E2, S2`), mapped by column index
  - course + teacher: `td.table-element-text-align-start` (teacher via `a[href^="teacherinfo.html"]`)
  - grade cell: `a[href^="scores.html"]`, text `<letter><percent>`; `[ i ]` = no grade yet; `td.notInSession` = future term
  - absences/tardies: last two `td`, `a[href^="attendancedates.html"]`
- Also keep each cell's `scores.html` href (`frn`, `begdate`, `enddate`, `fg`, `schoolid`), since `get_class_scores` needs them.

## `get_class_scores(course, term?)`
1. Resolve `course` (fuzzy match on course name) and `term` (default: the current `S`/`P` column with dates) from the `get_grades` scrape.
2. `GET scores.html?...` (HTML) â†’ read `[data-pss-student-assignment-scores]@data-sectionid` and the `studentFRN` in
   `[data-ng-init]`. The section id **cannot** be derived from `frn`, so this extra GET per section is required (cache it).
3. `POST /ws/xte/assignment/lookup` with `{ section_ids:[sectionId], student_ids:[studentDcid], start_date, end_date }`.
   - `studentDcid` = `studentFRN` minus its `001` prefix, or `dcid` from plugin `students.json`.
   - Stored terms (no dates, e.g. `E1`/`S2`) use `store_codes:[fg]`. That has returned empty so far.
4. Return assignment name, category, due date, points/percent/letter, and the flags (missing/late/exempt/absent/collected).

## `get_attendance`
- Primary (JSON): plugin endpoints. They need `studentDcid`, `schoolDcid`, `termDcid` (from `students.json` and `terms.json`) plus the
  plugin settings values (`plugin_settings.json`):
  - per-period records: `json/powerschool/student/attendance.json`
  - daily ADA/ADM: `json/dashboard/student/attAdaAdm.json` (+ `adaAdmExc.json`)
- Fallback / summary (HTML): `/guardian/attendance.html` â†’ `table.grid` (course Ã— week code grid), and
  `/guardian/attendancedatesall.html?frn=â€¦&codes=*abs|*tar&term=â€¦` for date lists.
- Risk: the plugin is third-party and district-installed, so its availability and param names may change. Keep the HTML fallback.
- Never navigate to `mba_attendance_monitor/home.html?ac=logoff` (it logs out).

## `get_schedule` â€” âš  HTML scraping
- No JSON endpoint. Scrape:
  - `/guardian/myschedulematrix.html` â†’ `table#schedMatrixTable` (header `Day | Terms | 1..8`, cells have course, teacher, room)
  - optional weekly view `/guardian/myschedule.html` â†’ `table#tableStudentSchedMatrix.gridSched`, `td.scheduleClass<N>`
    blocks with bell times; day headers carry dates.

## `get_grade_history` â€” âš  HTML scraping
- No JSON endpoint. Scrape `/guardian/termgrades.html`:
  - discover years/terms from `a[href*="termgrades.html"]` (`?histyearid=` for prior years, `?termid=&schoolid=` for terms)
  - data: `table.grid`, with repeated column groups `<Term> | Course | Grade | % | Cit | Hrs`. Split each row by group.
  - an empty term shows "There are no term gradesâ€¦"

## `get_gpa` â€” âš  no backing endpoint or page
- No GPA appears anywhere in the guardian portal for this district (no endpoint, no visible text).
- Option: compute a weighted/unweighted GPA locally from `get_grade_history` (Grade + Hrs), using a configurable scale.
  Label the result as an estimate rather than an official figure.

## `what_if_grade` â€” Derived
- Inputs: course, term, plus hypothetical scores (new or replacing existing assignments).
- Uses `get_class_scores` data. Limitation: **category weights are not exposed** by `/ws/xte/assignment/lookup`.
  Only category name/color and a per-assignment `weight` are available. Approach:
  1. Calculate with total points (Î£ scorepointsÃ—weight / Î£ totalpointvalueÃ—weight, excluding exempt and not-counted ones).
  2. Check it against the current percent on `home.html`. If the two disagree, report that the class probably uses category
     weighting, and accept user-supplied category weights.

## Cross-cutting implementation notes
- Session: start a headed Playwright login (persistent profile in `.auth/`), then export `JSESSIONID` + `psaid` into memory
  (or a gitignored `.auth/` file) and use plain `fetch`. Idle timeout is about 40 min. Re-login on `401` or `302 â†’ /public/`.
- Multiple students: `students.json` listed 2 students. The mechanism for switching the active student in HTML pages was not
  recorded (the `#students-list` markup was empty in the saved HTML, probably populated client-side). This needs a follow-up
  recon before multi-student support.
- Rate limit: keep at least ~1â€“2 s between requests, and cache `scores.html` section-id lookups.
