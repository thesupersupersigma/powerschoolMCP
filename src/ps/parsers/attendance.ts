import { clean, lines, load } from "./util.js";

export interface AttendanceMark {
  date: string;
  code: string;
}

export interface AttendanceCourse {
  course: string;
  expression: string;
  /** Codes other than present ("P"), "." and "-" and blanks. */
  marks: AttendanceMark[];
  present_days: number;
}

export interface AttendanceHtml {
  courses: AttendanceCourse[];
  weeks: number;
}

const DAY_OFFSETS = [0, 1, 2, 3, 4];

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Attendance grid (attendance.html). Headers only carry month/day, so the school year is inferred. */
export function parseAttendanceHtml(html: string, referenceYear = new Date().getFullYear()): AttendanceHtml {
  const $ = load(html);
  const table = $("table.grid").first();
  const rows = table.find("tr");
  const head = rows.first().children("th");
  const weekStarts: string[] = [];
  let year = referenceYear;
  let prevMonth = 0;
  head.each((_, th) => {
    const m = /(\d{1,2})\/(\d{1,2})\s*-/.exec(clean($(th).text()));
    if (!m) return;
    const month = parseInt(m[1], 10);
    if (prevMonth && month < prevMonth) year++;
    prevMonth = month;
    weekStarts.push(`${year}-${String(month).padStart(2, "0")}-${m[2].padStart(2, "0")}`);
  });

  const courses: AttendanceCourse[] = [];
  rows.each((_, tr) => {
    const tds = $(tr).children("td");
    if (tds.length < 3) return;
    const first = lines($, tds.eq(0));
    if (!first[0]) return;
    const marks: AttendanceMark[] = [];
    let present = 0;
    tds.slice(2).each((i, td) => {
      const code = clean($(td).text());
      const week = weekStarts[Math.floor(i / 5)];
      if (!week) return;
      if (code === "P") present++;
      if (!code || code === "." || code === "-" || code === "--" || code === ".." || code === "P") return;
      marks.push({ date: addDays(week, DAY_OFFSETS[i % 5]), code });
    });
    courses.push({ course: first[0], expression: clean(tds.eq(1).text()), marks, present_days: present });
  });
  return { courses, weeks: weekStarts.length };
}

/** Dates of the first enrolment ("E: mm/dd/yyyy") found on the page, used to anchor the school year. */
export function guessSchoolYearStart(html: string): number | undefined {
  const m = /E:\s*\d{1,2}\/\d{1,2}\/(\d{4})/.exec(html);
  return m ? parseInt(m[1], 10) : undefined;
}
