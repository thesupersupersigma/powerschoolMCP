import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseHome, parseGradeText } from "../src/ps/parsers/home.js";
import { parseScoresPage } from "../src/ps/parsers/scores.js";
import { parseTermGrades } from "../src/ps/parsers/termgrades.js";
import { parseMatrixSchedule, parseWeekSchedule } from "../src/ps/parsers/schedule.js";
import { parseAttendanceHtml } from "../src/ps/parsers/attendance.js";
import { parseTeacherComments } from "../src/ps/parsers/comments.js";
import { normalizeAssignments } from "../src/ps/assignments.js";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

describe("home parser", () => {
  const home = parseHome(fx("home.html"));
  it("reads terms, courses and header name", () => {
    expect(home.terms).toEqual(["P1", "E1", "S1", "P2", "E2", "S2"]);
    expect(home.courses).toHaveLength(3);
    expect(home.headerName).toBe("Jamie Testerson");
  });
  it("reads course metadata", () => {
    const c = home.courses[0];
    expect(c).toMatchObject({ ccid: "1001", expression: "1(S)", name: "Fake Algebra II (F)", teacher: "Teacher, Pat", room: "A101", absences: 2, tardies: 1 });
  });
  it("reads grades, ungraded and not-in-session cells", () => {
    const g = home.courses[0].grades;
    expect(g[0]).toMatchObject({ term: "P1", letter: "B", percent: 85, has_grade: true, in_session: true });
    expect(g[0].link).toMatchObject({ frn: "00400000001", fg: "P1", begdate: "08/04/2020", enddate: "12/15/2099", schoolid: "900" });
    expect(g[1]).toMatchObject({ term: "E1", has_grade: false, letter: null });
    expect(g[2]).toMatchObject({ term: "S1", letter: "B+", percent: 88 });
    expect(g[3]).toMatchObject({ term: "P2", in_session: false, has_grade: false, link: null });
    expect(home.courses[2].grades[0].has_grade).toBe(false);
  });
  it("parses grade text variants", () => {
    expect(parseGradeText("B+ 88")).toEqual({ letter: "B+", percent: 88 });
    expect(parseGradeText("[ i ]")).toEqual({ letter: null, percent: null });
    expect(parseGradeText("A 100%")).toEqual({ letter: "A", percent: 100 });
    expect(parseGradeText("--")).toEqual({ letter: null, percent: null });
  });
});

describe("scores page parser", () => {
  it("extracts section id and student dcid", () => {
    expect(parseScoresPage(fx("scores.html"))).toMatchObject({
      sectionId: "555001", studentFrn: "001777001", studentDcid: "777001", termId: "3601", schoolId: "900",
      begdate: "08/04/2026", enddate: "12/15/2026", storecode: "P1", isStored: false,
    });
  });
  it("returns nulls for unrelated html", () => {
    expect(parseScoresPage("<html></html>")).toMatchObject({ sectionId: null, studentDcid: null });
  });
});

describe("termgrades parser", () => {
  it("splits side-by-side term groups", () => {
    const p = parseTermGrades(fx("termgrades.html"));
    expect(p.empty).toBe(false);
    expect(p.terms.map((t) => t.term)).toEqual(["S1", "S2"]);
    expect(p.terms[0].courses[0]).toEqual({ course: "Fake Algebra II (F)", grade: "B+", percent: 88, citizenship: null, credit: 0.5 });
    expect(p.terms[1].courses[1]).toMatchObject({ grade: "B", percent: 84 });
    expect(p.links.map((l) => l.kind)).toEqual(["year", "term"]);
  });
  it("detects the empty page", () => {
    expect(parseTermGrades(fx("termgrades-empty.html"))).toMatchObject({ empty: true, terms: [] });
  });
});

describe("schedule parsers", () => {
  it("parses the weekly bell schedule with rowspans", () => {
    const days = parseWeekSchedule(fx("myschedule.html"));
    expect(days.map((d) => [d.day, d.date])).toEqual([["Monday", "2026-11-02"], ["Tuesday", "2026-11-03"]]);
    expect(days[0].blocks[0]).toEqual({ course: "Fake Algebra II (F)", teacher: "Teacher, Pat", room: "A101", start: "08:30", end: "10:00" });
    expect(days[1].blocks.map((b) => b.start)).toEqual(["10:15", "13:00"]);
  });
  it("parses the period matrix including conflict cells", () => {
    const rows = parseMatrixSchedule(fx("myschedulematrix.html"));
    expect(rows).toHaveLength(2);
    expect(rows[0].entries[0]).toEqual({ period: 1, course: "Fake Algebra II (F)", course_number: "5005.1", teacher: "Teacher, Pat", room: "A101", expression: "1(S)", term: "S1" });
    expect(rows[1].entries.map((e) => e.course)).toEqual(["Fake Gym (F)", "Fake Band"]);
    expect(rows[1].entries.every((e) => e.period === 3)).toBe(true);
  });
});

describe("attendance html parser", () => {
  const a = parseAttendanceHtml(fx("attendance.html"), 2026);
  it("maps non-present codes to dates", () => {
    expect(a.weeks).toBe(2);
    expect(a.courses[0].marks).toEqual([{ date: "2026-09-09", code: "TDY" }, { date: "2026-09-11", code: "MED" }]);
    expect(a.courses[0].present_days).toBe(3);
    expect(a.courses[1].marks).toEqual([]);
  });
});

describe("teacher comments parser", () => {
  it("reads rows and blank comments", () => {
    const c = parseTeacherComments(fx("teachercomments.html"));
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ course: "Fake Algebra II (F)", teacher: "Teacher, Pat", comment: "Great participation this term." });
    expect(c[1].comment).toBeNull();
  });
});

describe("assignment normaliser", () => {
  const list = normalizeAssignments(JSON.parse(fx("lookup.json")));
  it("flattens and flags", () => {
    expect(list).toHaveLength(7);
    const by = Object.fromEntries(list.map((a) => [a.name, a]));
    expect(by["Quiz 1"]).toMatchObject({ score: 18, points_possible: 20, percent: 90, category: "Quizzes", status: "scored" });
    expect(by["Homework 4"]).toMatchObject({ status: "missing", flags: ["missing"] });
    expect(by["Essay"].flags).toEqual(["late"]);
    expect(by["Lab Safety"]).toMatchObject({ status: "collected", score: null });
    expect(by["Excused Quiz"].status).toBe("exempt");
    expect(by["Future Project"].status).toBe("not_scored");
  });
  it("tolerates garbage", () => {
    expect(normalizeAssignments(null)).toEqual([]);
    expect(normalizeAssignments([{}, 1, { _assignmentsections: [null] }])).toEqual([]);
  });
});

describe.skipIf(!existsSync("recon-output/raw"))("against real recon-output (local only)", () => {
  const raw = (f: string) => (JSON.parse(readFileSync(`recon-output/raw/${f}`, "utf8")) as { body: string }).body;
  it("parses the real home page", () => {
    const h = parseHome(raw("0003_GET_guardian_home.html.json"));
    expect(h.terms.length).toBeGreaterThanOrEqual(3);
    expect(h.courses.length).toBeGreaterThan(3);
    expect(h.courses.every((c) => c.name && c.grades.length === h.terms.length)).toBe(true);
    expect(h.courses.some((c) => c.grades.some((g) => g.link))).toBe(true);
  });
  it("parses the real scores page", () => {
    const s = parseScoresPage(raw("0023_GET_guardian_scores.html.json"));
    expect(s.sectionId).toMatch(/^\d+$/);
    expect(s.studentDcid).toMatch(/^\d+$/);
  });
  it("parses real schedule, history, attendance and comments pages", () => {
    expect(parseWeekSchedule(raw("0562_GET_guardian_myschedule.html.json")).some((d) => d.blocks.length > 0)).toBe(true);
    expect(parseMatrixSchedule(raw("0657_GET_guardian_myschedulematrix.html.json")).some((r) => r.entries.length > 0)).toBe(true);
    expect(parseTermGrades(raw("0634_GET_guardian_termgrades.html.json")).terms.length).toBeGreaterThan(0);
    expect(parseAttendanceHtml(raw("0543_GET_guardian_attendance.html.json"), 2026).courses.length).toBeGreaterThan(0);
    expect(parseTeacherComments(raw("0648_GET_guardian_teachercomments.html.json")).length).toBeGreaterThan(0);
  });
});

