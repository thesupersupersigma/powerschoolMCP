import { clean, lines, load, toInt } from "./util.js";

export interface ScoreLink {
  href: string;
  frn: string;
  fg: string;
  begdate: string | null;
  enddate: string | null;
  schoolid: string | null;
}

export interface GradeCell {
  term: string;
  letter: string | null;
  percent: number | null;
  has_grade: boolean;
  in_session: boolean;
  link: ScoreLink | null;
}

export interface HomeCourse {
  ccid: string;
  expression: string;
  name: string;
  teacher: string | null;
  room: string | null;
  grades: GradeCell[];
  absences: number | null;
  tardies: number | null;
}

export interface HomeData {
  terms: string[];
  courses: HomeCourse[];
  /** Name shown in the page header; used only to work out which student the session is showing. */
  headerName: string | null;
}

export function parseScoreHref(href: string): ScoreLink | null {
  let u: URL;
  try {
    u = new URL(href, "https://ps.invalid/guardian/");
  } catch {
    return null;
  }
  const frn = u.searchParams.get("frn");
  const fg = u.searchParams.get("fg");
  if (!frn || !fg) return null;
  return { href, frn, fg, begdate: u.searchParams.get("begdate"), enddate: u.searchParams.get("enddate"), schoolid: u.searchParams.get("schoolid") };
}

export function parseGradeText(raw: string): { letter: string | null; percent: number | null } {
  const t = clean(raw);
  if (!t || /\[\s*i\s*\]/i.test(t)) return { letter: null, percent: null };
  const m = /^([A-Za-z][+-]?|--)?\s*(\d+(?:\.\d+)?)?\s*%?$/.exec(t);
  if (!m) return { letter: null, percent: null };
  return { letter: m[1] && m[1] !== "--" ? m[1] : null, percent: m[2] !== undefined ? parseFloat(m[2]) : null };
}

export function parseHome(html: string): HomeData {
  const $ = load(html);
  const table = $("table.linkDescList.grid").first();
  const terms = table
    .find("tr")
    .first()
    .find("th")
    .map((_, th) => clean($(th).text()))
    .get()
    .filter((t) => /^[A-Z]{1,2}\d$/.test(t));

  const courses: HomeCourse[] = [];
  table.find('tr[id^="ccid_"]').each((_, tr) => {
    const row = $(tr);
    const tds = row.children("td");
    let courseIdx = -1;
    tds.each((i, td) => {
      if (courseIdx < 0 && $(td).hasClass("table-element-text-align-start")) courseIdx = i;
    });
    if (courseIdx < 0) return;
    const cell = tds.eq(courseIdx);
    const ls = lines($, cell);
    const mail = cell.find('a[href^="mailto:"]').first();
    // The live portal prefixes the link text with a screen-reader "Email" label; drop it.
    const teacher = clean(mail.text()).replace(/^email\s+/i, "") || null;
    const roomMatch = /Rm:\s*(\S+)/i.exec(clean(cell.find(".display-flex").text()) || ls.join(" "));
    const grades: GradeCell[] = terms.map((term, i) => {
      const td = tds.eq(courseIdx + 1 + i);
      const a = td.find('a[href*="scores.html"]').first();
      const inSession = !td.hasClass("notInSession");
      if (!a.length) return { term, letter: null, percent: null, has_grade: false, in_session: inSession, link: null };
      const g = parseGradeText(lines($, a).join(" "));
      return { term, ...g, has_grade: g.letter !== null || g.percent !== null, in_session: inSession, link: parseScoreHref(a.attr("href") ?? "") };
    });
    const tail = tds.slice(courseIdx + 1 + terms.length);
    courses.push({
      ccid: (row.attr("id") ?? "").replace(/^ccid_/, ""),
      expression: clean(tds.eq(0).text()),
      name: ls[0] ?? "",
      teacher,
      room: roomMatch ? roomMatch[1] : null,
      grades,
      absences: toInt(tail.eq(0).text()),
      tardies: toInt(tail.eq(1).text()),
    });
  });

  return { terms, courses, headerName: clean($("#firstlast").first().text()) || null };
}
