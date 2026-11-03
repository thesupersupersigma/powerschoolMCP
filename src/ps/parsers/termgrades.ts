import { clean, load, toNum } from "./util.js";

export interface TermCourse {
  course: string;
  grade: string | null;
  percent: number | null;
  citizenship: string | null;
  credit: number | null;
}

export interface TermBlock {
  term: string;
  courses: TermCourse[];
}

export interface TermGradesPage {
  empty: boolean;
  terms: TermBlock[];
  /** Links to other years/terms: relative hrefs for termgrades.html only. */
  links: { label: string; href: string; kind: "year" | "term" }[];
}

export function parseTermGrades(html: string): TermGradesPage {
  const $ = load(html);
  const links: TermGradesPage["links"] = [];
  const seen = new Set<string>();
  $('a[href*="termgrades.html?"]').each((_, a) => {
    const href = ($(a).attr("href") ?? "").trim();
    if (!/[?&](histyearid|termid)=/i.test(href) || seen.has(href)) return;
    seen.add(href);
    links.push({ label: clean($(a).text()), href, kind: /histyearid=/i.test(href) ? "year" : "term" });
  });

  const table = $("table.grid").first();
  const rows = table.find("tr");
  if (!rows.length || /no term grades/i.test(clean(table.text()).slice(0, 200)) && rows.length <= 2) {
    return { empty: true, terms: [], links };
  }

  const terms: TermBlock[] = [];
  let groups: { label: string }[] = [];
  rows.each((_, tr) => {
    const row = $(tr);
    const ths = row.children("th");
    const tds = row.children("td");
    if (ths.length && !tds.length) {
      const labels = ths.map((_, th) => clean($(th).text())).get();
      // A header row is either the term-label row (every th spans a group) or the column-name row.
      if (labels.some((l) => /^course$/i.test(l))) return;
      groups = labels.filter(Boolean).map((label) => ({ label }));
      groups.forEach((g) => {
        if (!terms.some((t) => t.term === g.label)) terms.push({ term: g.label, courses: [] });
      });
      return;
    }
    if (!tds.length || !groups.length) return;
    groups.forEach((g, gi) => {
      const chunk = tds.slice(gi * 5, gi * 5 + 5);
      const course = clean(chunk.eq(0).text());
      if (!course) return;
      terms
        .find((t) => t.term === g.label)!
        .courses.push({
          course,
          grade: clean(chunk.eq(1).text()) || null,
          // The portal shows "0" when it has no stored percent; only trust 0 alongside an F.
          percent: ((p, g) => (p === 0 && g && !/^F/i.test(g) ? null : p))(toNum(chunk.eq(2).text()), clean(chunk.eq(1).text())),
          citizenship: clean(chunk.eq(3).text()) || null,
          credit: toNum(chunk.eq(4).text()),
        });
    });
  });
  const filled = terms.filter((t) => t.courses.length);
  return { empty: filled.length === 0, terms: filled, links };
}
