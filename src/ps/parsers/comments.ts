import { clean, load } from "./util.js";

export interface TeacherComment {
  expression: string;
  course_number: string | null;
  course: string;
  teacher: string | null;
  comment: string | null;
}

export function parseTeacherComments(html: string): TeacherComment[] {
  const $ = load(html);
  const out: TeacherComment[] = [];
  $("table.grid.linkDescList tr").each((_, tr) => {
    const tds = $(tr).children("td");
    if (tds.length < 5) return;
    const comment = clean(tds.eq(4).text());
    out.push({
      expression: clean(tds.eq(0).text()),
      course_number: clean(tds.eq(1).text()) || null,
      course: clean(tds.eq(2).text()),
      teacher: clean(tds.eq(3).find('a[href^="mailto:"]').first().text()) || clean(tds.eq(3).text()) || null,
      comment: comment || null,
    });
  });
  return out;
}
