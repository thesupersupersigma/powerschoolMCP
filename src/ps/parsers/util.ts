import * as cheerio from "cheerio";

export type $ = cheerio.CheerioAPI;
export type Sel = ReturnType<cheerio.CheerioAPI>;

export const load = (html: string): $ => cheerio.load(html);

/** Collapses whitespace and strips nbsp / directional marks. */
export function clean(s: string | undefined | null): string {
  return (s ?? "")
    .replace(/[\u00a0\u200e\u200f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Text of an element with <br> turned into line breaks, as an array of cleaned, non-empty lines. */
export function lines($: $, el: Sel): string[] {
  const c = el.clone();
  c.find("br").replaceWith("\n");
  c.find("script,style").remove();
  return c
    .text()
    .split("\n")
    .map(clean)
    .filter(Boolean);
}

export function toInt(s: string | undefined | null): number | null {
  const m = /-?\d+/.exec(clean(s));
  return m ? parseInt(m[0], 10) : null;
}

export function toNum(s: string | undefined | null): number | null {
  const m = /-?\d+(?:\.\d+)?/.exec(clean(s));
  return m ? parseFloat(m[0]) : null;
}

/** MM/DD/YYYY -> YYYY-MM-DD (null if not a date). */
export function usDateToIso(s: string | undefined | null): string | null {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s ?? "");
  if (!m) return null;
  return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

export interface PlacedCell {
  row: number;
  col: number;
  el: Sel;
}

/** Places table cells on a grid honouring rowspan/colspan. */
export function placeCells($: $, table: Sel): PlacedCell[] {
  const occ = new Map<number, Set<number>>();
  const out: PlacedCell[] = [];
  table.find("tr").each((r, tr) => {
    let col = 0;
    $(tr)
      .children("td,th")
      .each((_, cell) => {
        while (occ.get(r)?.has(col)) col++;
        const el = $(cell);
        const rs = Math.max(1, parseInt(el.attr("rowspan") ?? "1", 10) || 1);
        const cs = Math.max(1, parseInt(el.attr("colspan") ?? "1", 10) || 1);
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) {
          if (!occ.has(r + i)) occ.set(r + i, new Set());
          occ.get(r + i)!.add(col + j);
        }
        out.push({ row: r, col, el });
        col += cs;
      });
  });
  return out;
}
