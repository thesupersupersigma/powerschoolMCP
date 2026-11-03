import { clean, lines, load, placeCells, usDateToIso } from "./util.js";

export interface ScheduleBlock {
  course: string;
  teacher: string | null;
  room: string | null;
  start: string | null;
  end: string | null;
}

export interface ScheduleDay {
  day: string;
  date: string | null;
  blocks: ScheduleBlock[];
}

function to24(t: string): string | null {
  const m = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(t);
  if (!m) return null;
  let h = parseInt(m[1], 10) % 12;
  if (m[3].toUpperCase() === "PM") h += 12;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** Weekly bell schedule (myschedule.html). */
export function parseWeekSchedule(html: string): ScheduleDay[] {
  const $ = load(html);
  const table = $("table#tableStudentSchedMatrix").first();
  const cells = placeCells($, table);
  const days = new Map<number, ScheduleDay>();
  for (const c of cells.filter((x) => x.row === 0 && x.el.is("th"))) {
    const m = /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s*(\d{1,2}\/\d{1,2}\/\d{4})?/i.exec(clean(c.el.text()));
    if (m) days.set(c.col, { day: m[1], date: usDateToIso(m[2]), blocks: [] });
  }
  for (const c of cells) {
    if (c.row === 0 || !/scheduleClass\d+/.test(c.el.attr("class") ?? "")) continue;
    const ls = lines($, c.el);
    const day = days.get(c.col);
    if (!day || ls.length === 0) continue;
    const timeLine = ls.find((l) => /\d{1,2}:\d{2}\s*[AP]M\s*-\s*\d{1,2}:\d{2}\s*[AP]M/i.test(l)) ?? "";
    const [s, e] = timeLine.split("-");
    const rest = ls.filter((l) => l !== timeLine);
    day.blocks.push({
      course: rest[0] ?? "",
      teacher: rest[1] ?? null,
      room: rest[2] ?? null,
      start: s ? to24(s) : null,
      end: e ? to24(e) : null,
    });
  }
  return [...days.values()].map((d) => ({ ...d, blocks: d.blocks.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "")) }));
}

export interface MatrixEntry {
  period: number;
  course: string;
  course_number: string | null;
  teacher: string | null;
  room: string | null;
  expression: string | null;
  term: string | null;
}

export interface MatrixRow {
  day: string;
  dates: string | null;
  term: string | null;
  entries: MatrixEntry[];
}

function parseMatrixBlock($: ReturnType<typeof load>, el: ReturnType<ReturnType<typeof load>>, period: number, term: string | null): MatrixEntry | null {
  const ps = el.find("p").map((_, p) => clean($(p).text())).get().filter(Boolean);
  if (!ps.length) return null;
  const room = ps.find((p) => /^Rm:/i.test(p));
  const exprLine = ps.find((p) => /^\d+\([A-Za-z-]+\)/.test(p));
  const courseNum = ps.find((p) => /^\d{3,}\.\d+/.test(p));
  const used = new Set([room, exprLine, courseNum].filter(Boolean) as string[]);
  const free = ps.filter((p) => !used.has(p));
  return {
    period,
    course: free[0] ?? "",
    course_number: courseNum ?? null,
    teacher: free[1] ?? null,
    room: room ? room.replace(/^Rm:\s*/i, "") : null,
    expression: exprLine ? (/^(\S+)/.exec(exprLine)?.[1] ?? null) : null,
    term,
  };
}

/** Period x day matrix (myschedulematrix.html). */
export function parseMatrixSchedule(html: string): MatrixRow[] {
  const $ = load(html);
  const out: MatrixRow[] = [];
  $("table#schedMatrixTable tr").each((_, tr) => {
    const row = $(tr);
    const th = row.children("th").first();
    const tds = row.children("td");
    if (!th.length || tds.length < 3) return;
    const term = clean(tds.eq(1).text()) || null;
    const entries: MatrixEntry[] = [];
    tds.slice(2).each((i, td) => {
      const el = $(td);
      const divs = el.children("div");
      const blocks = divs.length ? divs.toArray().map((d) => $(d)) : [el];
      for (const b of blocks) {
        const e = parseMatrixBlock($, b, i + 1, term);
        if (e) entries.push(e);
      }
    });
    out.push({ day: clean(th.text()), dates: clean(tds.eq(0).text()) || null, term, entries });
  });
  return out;
}
