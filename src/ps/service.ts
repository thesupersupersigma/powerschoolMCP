import { normalizeAssignments, type Assignment } from "./assignments.js";
import { TtlCache } from "./cache.js";
import type { PsClient } from "./client.js";
import { PsError, SessionExpiredError, StudentError, AllowlistError } from "./errors.js";
import { matchCourse } from "./match.js";
import { parseAttendanceHtml } from "./parsers/attendance.js";
import { parseTeacherComments } from "./parsers/comments.js";
import { parseHome, type GradeCell, type HomeCourse, type HomeData, type ScoreLink } from "./parsers/home.js";
import { parseMatrixSchedule, parseWeekSchedule } from "./parsers/schedule.js";
import { parseTermGrades, type TermBlock } from "./parsers/termgrades.js";
import { usDateToIso } from "./parsers/util.js";
import { SectionMap } from "./sections.js";
import type { SessionStore } from "./session.js";

export interface Student {
  index: number;
  name: string;
  dcid: string;
  school_number: string | null;
  grade_level: string | null;
  active: boolean;
}

export interface ServiceOptions {
  client: PsClient;
  store: SessionStore;
  cache: TtlCache;
  defaultStudent?: string;
  now?: () => Date;
}

const PLUGIN = "/guardian/mba_attendance_monitor/json";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const sortedTokens = (s: string) => norm(s).split(" ").filter(Boolean).sort().join(" ");

export const lookupDate = (us: string): string | null => {
  const iso = usDateToIso(us);
  if (!iso) return null;
  const [y, m, d] = iso.split("-");
  return `${y}-${parseInt(m, 10)}-${parseInt(d, 10)}`;
};

export class PsService {
  readonly client: PsClient;
  readonly store: SessionStore;
  private readonly cache: TtlCache;
  private readonly sections: SectionMap;
  private readonly defaultStudent?: string;
  private readonly now: () => Date;

  constructor(o: ServiceOptions) {
    this.client = o.client;
    this.store = o.store;
    this.cache = o.cache;
    this.defaultStudent = o.defaultStudent?.trim() || undefined;
    this.now = o.now ?? (() => new Date());
    this.sections = new SectionMap(o.client);
  }

  private cached<T>(tool: string, args: unknown, fn: () => Promise<T>, ttlMs?: number): Promise<T> {
    return this.cache.wrap(TtlCache.key(tool, args, this.store.setAt), fn, ttlMs);
  }

  // ---------- students ----------

  async students(): Promise<Student[]> {
    const raw = await this.cached("students", null, async () => {
      const rows = await this.client.postForm<Record<string, unknown>[]>(`${PLUGIN}/students/students.json`, {});
      return Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object" && r.dcid) : [];
    }, 10 * 60_000);
    const home = await this.home();
    const header = home.headerName ? sortedTokens(home.headerName) : null;
    const list = raw.map((r, i) => {
      const lastFirst = String(r.lastfirst ?? "");
      const name = lastFirst.includes(",") ? lastFirst.split(",").reverse().map((x) => x.trim()).join(" ") : lastFirst;
      return { index: i + 1, name, dcid: String(r.dcid), school_number: r.schoolid ? String(r.schoolid) : null, grade_level: r.grade_level ? String(r.grade_level) : null, active: false };
    });
    let active = header ? list.findIndex((s) => sortedTokens(s.name) === header) : -1;
    if (active < 0) active = 0;
    if (list[active]) list[active].active = true;
    return list;
  }

  async resolveStudent(arg?: string): Promise<Student> {
    const list = await this.students();
    if (!list.length) throw new StudentError("No students were found on this PowerSchool login.");
    const want = (arg ?? this.defaultStudent)?.trim();
    if (!want) return list.find((s) => s.active) ?? list[0];
    if (/^\d+$/.test(want)) {
      const s = list[parseInt(want, 10) - 1];
      if (s) return s;
    } else {
      const q = norm(want);
      const hits = list.filter((s) => norm(s.name).includes(q) || sortedTokens(s.name) === sortedTokens(want));
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) throw new StudentError(`"${want}" matches more than one student. Use list_students and pass the index.`);
    }
    throw new StudentError(`No student matches "${want}". Use list_students to see the available students.`);
  }

  /** HTML pages only ever show the student PowerSchool has active; the portal's switch mechanism has not been identified. */
  async activeStudent(arg?: string): Promise<Student> {
    const s = await this.resolveStudent(arg);
    if (!s.active) {
      throw new StudentError(
        "That student is not the one PowerSchool currently shows. Only the active student's grade pages can be read (the student-switch mechanism is not supported yet).",
      );
    }
    return s;
  }

  // ---------- session ----------

  async status(): Promise<Record<string, unknown>> {
    const creds = this.store.get();
    if (!creds) return { logged_in: false, message: "No PowerSchool session. Run ps-login on your PC (npm run login for local mode, npm run login:server for a deployed server)." };
    if (this.store.expired) return { logged_in: false, message: "The PowerSchool session expired. Run ps-login again." };
    try {
      const seconds = await this.client.secondsRemaining();
      let active: string | undefined;
      try {
        active = (await this.students()).find((s) => s.active)?.name;
      } catch {
        /* status must still work if the student list cannot be loaded */
      }
      return {
        logged_in: true,
        seconds_remaining: seconds,
        minutes_remaining: Math.round(seconds / 6) / 10,
        active_student: active ?? null,
        session_age_min: this.store.setAt ? Math.round((Date.now() - this.store.setAt) / 60_000) : null,
      };
    } catch (e) {
      if (e instanceof SessionExpiredError) return { logged_in: false, message: "The PowerSchool session expired. Run ps-login again." };
      throw e;
    }
  }

  // ---------- home / grades ----------

  home(): Promise<HomeData> {
    return this.cached("home", null, async () => parseHome(await this.client.getHtml("/guardian/home.html")));
  }

  /** The grade column that is "now": a dated term whose range covers today (shortest span wins), else the latest one that has ended. */
  currentCell(course: HomeCourse): GradeCell | null {
    const today = this.now().toISOString().slice(0, 10);
    const dated = course.grades
      .filter((g) => g.link?.begdate && g.link.enddate)
      .map((g) => ({ g, from: usDateToIso(g.link!.begdate)!, to: usDateToIso(g.link!.enddate)! }))
      .filter((x) => x.from && x.to);
    const covering = dated.filter((x) => x.from <= today && today <= x.to).sort((a, b) => Date.parse(a.to) - Date.parse(a.from) - (Date.parse(b.to) - Date.parse(b.from)));
    if (covering.length) return covering[0].g;
    const past = dated.filter((x) => x.to < today).sort((a, b) => b.to.localeCompare(a.to));
    return past[0]?.g ?? dated[0]?.g ?? null;
  }

  // ---------- assignments ----------

  async assignmentsFor(course: HomeCourse, cell: GradeCell): Promise<Assignment[]> {
    const link: ScoreLink | null = cell.link;
    if (!link) return [];
    return this.cached("lookup", { frn: link.frn, fg: link.fg }, async () => {
      const sec = await this.sections.get(link);
      if (!sec.studentDcid) throw new PsError("Could not find the student id on the scores page");
      const base = { section_ids: [Number(sec.sectionId)], student_ids: [Number(sec.studentDcid)] };
      const start = link.begdate ? lookupDate(link.begdate) : null;
      const end = link.enddate ? lookupDate(link.enddate) : null;
      const body = start && end ? { ...base, start_date: start, end_date: end } : { ...base, store_codes: [link.fg] };
      const raw = await this.client.postJson<unknown>(`/ws/xte/assignment/lookup?_=${Date.now()}`, body);
      return normalizeAssignments(raw);
    });
  }

  async resolveCourse(query: string): Promise<{ home: HomeData; course: HomeCourse }> {
    const home = await this.home();
    const m = matchCourse(query, home.courses);
    if (m.ambiguous) throw new PsError(`"${query}" matches several classes: ${m.candidates.map((c) => `${c.name} (${c.expression})`).join("; ")}. Be more specific.`);
    if (!m.match) throw new PsError(`No class matches "${query}". Classes: ${home.courses.map((c) => `${c.name} (${c.expression})`).join("; ")}`);
    return { home, course: m.match };
  }

  cellFor(course: HomeCourse, term?: string): GradeCell {
    if (term) {
      const t = term.trim().toUpperCase();
      const cell = course.grades.find((g) => g.term.toUpperCase() === t);
      if (!cell) throw new PsError(`Unknown term "${term}". Terms on this account: ${course.grades.map((g) => g.term).join(", ")}`);
      return cell;
    }
    const cell = this.currentCell(course);
    if (!cell) throw new PsError(`No scored term was found for ${course.name}`);
    return cell;
  }

  // ---------- attendance ----------

  async attendance(student: Student, from?: string, to?: string): Promise<Record<string, unknown>> {
    const range = (d?: string) => (d ? usDateToIso(d) ?? (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null) : null);
    const f = range(from);
    const t = range(to);
    if ((from && !f) || (to && !t)) throw new PsError("Dates must be YYYY-MM-DD or MM/DD/YYYY");
    try {
      return await this.attendanceFromPlugin(student, f, t);
    } catch (e) {
      if (e instanceof SessionExpiredError || e instanceof AllowlistError || e instanceof StudentError) throw e;
      const active = await this.activeStudent(student.name);
      const html = await this.cached("attendance-html", active.dcid, async () => parseAttendanceHtml(await this.client.getHtml("/guardian/attendance.html")));
      return {
        source: "attendance.html (plugin unavailable)",
        courses: html.courses.map((c) => ({
          course: c.course,
          expression: c.expression,
          present_days: c.present_days,
          non_present: c.marks.filter((m) => (!f || m.date >= f) && (!t || m.date <= t)),
        })),
      };
    }
  }

  private async attendanceFromPlugin(student: Student, from: string | null, to: string | null): Promise<Record<string, unknown>> {
    const terms = await this.cached("terms", null, () => this.client.postForm<Record<string, string>[]>(`${PLUGIN}/powerschool/terms.json`, { term: "curyear" }), 60 * 60_000);
    const term = terms.find((x) => x?.dcid && x.isyearrec === "1") ?? terms.find((x) => x?.dcid);
    if (!term) throw new PsError("No term data from the attendance plugin");
    const settings = await this.cached("plugin-settings", null, () => this.client.postForm<Record<string, string>[]>(`${PLUGIN}/settings/plugin_settings.json`, {}), 60 * 60_000);
    const schoolDcid = settings.find((s) => s?.school_dcid && s.school_dcid !== "0")?.school_dcid ?? "0";
    const base: Record<string, string> = {
      studentDcid: student.dcid,
      schoolDcid,
      termDcid: term.dcid,
      termFilterMode: "TERM",
      dateRangeStart: term.firstday ?? "",
      dateRangeStop: term.lastday ?? "",
      dailyMinutesRequired: "-1",
      trackAttendanceSubmissions: "attendance_reasons",
      pmMode: "section",
    };
    const fetchRows = (extra: Record<string, string>) =>
      this.cached("att-plugin", { dcid: student.dcid, extra }, () => this.client.postForm<Record<string, string>[]>(`${PLUGIN}/powerschool/student/attendance.json`, { ...base, ...extra }));
    const [absent, tardy] = [await fetchRows({ presenceStatus: "Absent" }), await fetchRows({ code_category1: "tardy" })];
    const shape = (rows: Record<string, string>[]) =>
      (Array.isArray(rows) ? rows : [])
        .filter((r) => r?.att_date)
        .map((r) => ({ date: usDateToIso(r.att_date) ?? r.att_date, period: r.period_name, course: r.course_name, code: r.att_code, status: r.presence_status_cd, reason: r.ce_codes || null }))
        .filter((r) => (!from || r.date >= from) && (!to || r.date <= to))
        .sort((a, b) => b.date.localeCompare(a.date));
    const abs = shape(absent);
    const tdy = shape(tardy);
    return { source: "attendance plugin", from, to, absences: abs.length, tardies: tdy.length, absence_records: abs, tardy_records: tdy };
  }

  // ---------- schedule / history / comments ----------

  schedule(student: Student) {
    return this.cached("schedule", student.dcid, async () => {
      const week = parseWeekSchedule(await this.client.getHtml("/guardian/myschedule.html"));
      const matrix = parseMatrixSchedule(await this.client.getHtml("/guardian/myschedulematrix.html"));
      return { week, matrix };
    });
  }

  gradeHistory(student: Student): Promise<{ group: string; terms: TermBlock[] }[]> {
    return this.cached("history", student.dcid, async () => {
      const first = parseTermGrades(await this.client.getHtml("/guardian/termgrades.html"));
      const groups: { group: string; terms: TermBlock[] }[] = [];
      if (!first.empty) groups.push({ group: "current", terms: first.terms });
      const safe = first.links.filter((l) => /^termgrades\.html\?[A-Za-z0-9=&_]+$/.test(l.href)).slice(0, 12);
      for (const link of safe) {
        const page = parseTermGrades(await this.client.getHtml(`/guardian/${link.href}`));
        if (!page.empty) groups.push({ group: link.label || link.href, terms: page.terms });
      }
      return groups;
    });
  }

  teacherComments(student: Student, term?: string) {
    if (term && !/^[A-Za-z]{1,2}\d$/.test(term.trim())) throw new PsError("term must look like S1, P2 or E1");
    const q = term ? `?fg=${term.trim().toUpperCase()}` : "";
    return this.cached("comments", { d: student.dcid, term }, async () => parseTeacherComments(await this.client.getHtml(`/guardian/teachercomments.html${q}`)));
  }
}
