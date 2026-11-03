export interface Assignment {
  name: string;
  due: string | null;
  category: string | null;
  type: string;
  score: number | null;
  points_possible: number;
  percent: number | null;
  letter: string | null;
  weight: number;
  counted: boolean;
  status: "scored" | "missing" | "exempt" | "collected" | "not_scored";
  flags: string[];
  comment?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Normalises the /ws/xte/assignment/lookup array into a flat, compact assignment list. */
export function normalizeAssignments(raw: unknown): Assignment[] {
  const out: Assignment[] = [];
  if (!Array.isArray(raw)) return out;
  for (const a of raw) {
    if (!isObj(a) || !Array.isArray(a._assignmentsections)) continue;
    for (const s of a._assignmentsections) {
      if (!isObj(s)) continue;
      const sc = Array.isArray(s._assignmentscores) && isObj(s._assignmentscores[0]) ? (s._assignmentscores[0] as Obj) : {};
      const assoc = (Array.isArray(s._assignmentcategoryassociations) ? s._assignmentcategoryassociations : []).filter(isObj);
      const primary = assoc.find((c) => c.isprimary === true) ?? assoc[0];
      const cat = primary && isObj(primary._teachercategory) ? str(primary._teachercategory.name) : null;
      const possible = num(s.totalpointvalue) ?? 0;
      const score = num(sc.scorepoints);
      const flags: string[] = [];
      for (const [k, label] of [["ismissing", "missing"], ["islate", "late"], ["isexempt", "exempt"], ["iscollected", "collected"], ["isabsent", "absent"], ["isincomplete", "incomplete"]] as const) {
        if (sc[k] === true) flags.push(label);
      }
      const status: Assignment["status"] = flags.includes("missing") ? "missing" : flags.includes("exempt") ? "exempt" : score === null ? (flags.includes("collected") ? "collected" : "not_scored") : "scored";
      const pct = num(sc.scorepercent) ?? (score !== null && possible > 0 ? Math.round((score / possible) * 1000) / 10 : null);
      const comment = isObj(sc._assignmentscorecomment) ? str(sc._assignmentscorecomment.commentvalue) : null;
      out.push({
        name: str(s.name) ?? "(untitled)",
        due: str(s.duedate),
        category: cat,
        type: str(s.scoretype) ?? "POINTS",
        score,
        points_possible: possible,
        percent: pct,
        letter: str(sc.scorelettergrade),
        weight: num(s.weight) ?? 1,
        counted: s.iscountedinfinalgrade !== false,
        status,
        flags,
        ...(comment ? { comment } : {}),
      });
    }
  }
  return out.sort((x, y) => (y.due ?? "").localeCompare(x.due ?? ""));
}

/** Whether an assignment contributes to a points-based percentage. */
export function counts(a: Assignment): boolean {
  return a.counted && !a.flags.includes("exempt") && a.score !== null && a.points_possible > 0;
}
