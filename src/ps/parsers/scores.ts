import { clean, load } from "./util.js";

export interface ScoresPage {
  sectionId: string | null;
  studentFrn: string | null;
  /** Student dcid: the studentFRN without its 001 prefix. */
  studentDcid: string | null;
  termId: string | null;
  schoolId: string | null;
  begdate: string | null;
  enddate: string | null;
  storecode: string | null;
  isStored: boolean;
  courseName: string | null;
}

function ng(init: string, key: string): string | null {
  const m = new RegExp(`${key}\\s*=\\s*'([^']*)'`).exec(init);
  return m ? m[1] : null;
}

export function parseScoresPage(html: string): ScoresPage {
  const $ = load(html);
  const holder = $("[data-pss-student-assignment-scores]").first();
  const init = $("[data-ng-init]")
    .map((_, e) => $(e).attr("data-ng-init") ?? "")
    .get()
    .join(";");
  const frn = ng(init, "studentFRN");
  const digits = (v: string | undefined) => (v && /^\d+$/.test(v) ? v : null);
  return {
    sectionId: digits(holder.attr("data-sectionid")),
    studentFrn: frn,
    studentDcid: frn ? frn.replace(/^001/, "") : null,
    termId: digits(holder.attr("data-termid")),
    schoolId: digits(holder.attr("data-schoolid")),
    begdate: ng(init, "beginningDate"),
    enddate: ng(init, "endingDate"),
    storecode: ng(init, "storecode"),
    isStored: ng(init, "isStored") === "true",
    courseName: clean($("table.linkDescList tr").eq(1).children("td").first().text()) || null,
  };
}
