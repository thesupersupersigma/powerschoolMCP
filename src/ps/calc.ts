import { counts, type Assignment } from "./assignments.js";
import type { TermBlock } from "./parsers/termgrades.js";

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// ---------- what-if grade ----------

export interface Hypothetical {
  name?: string;
  category?: string;
  score: number;
  points_possible: number;
  /** Name of an existing assignment this hypothetical replaces (fuzzy, case-insensitive substring). */
  replaces?: string;
}

export interface CategoryBreakdown {
  category: string;
  earned: number;
  possible: number;
  percent: number | null;
}

export interface Calc {
  points_percent: number | null;
  earned: number;
  possible: number;
  assignments_counted: number;
  categories: CategoryBreakdown[];
  category_weighted_percent: number | null;
}

export function calculate(list: Assignment[], categoryWeights?: Record<string, number>): Calc {
  let earned = 0;
  let possible = 0;
  let n = 0;
  const cats = new Map<string, { e: number; p: number }>();
  for (const a of list) {
    if (!counts(a)) continue;
    const e = (a.score ?? 0) * a.weight;
    const p = a.points_possible * a.weight;
    earned += e;
    possible += p;
    n++;
    const key = a.category ?? "(uncategorised)";
    const c = cats.get(key) ?? { e: 0, p: 0 };
    c.e += e;
    c.p += p;
    cats.set(key, c);
  }
  const categories = [...cats.entries()].map(([category, c]) => ({
    category,
    earned: round(c.e, 2),
    possible: round(c.p, 2),
    percent: c.p > 0 ? round((c.e / c.p) * 100) : null,
  }));
  let weighted: number | null = null;
  if (categoryWeights && Object.keys(categoryWeights).length) {
    const w = new Map(Object.entries(categoryWeights).map(([k, v]) => [k.toLowerCase(), v]));
    let num = 0;
    let den = 0;
    for (const c of categories) {
      const weight = w.get(c.category.toLowerCase());
      if (weight === undefined || c.percent === null) continue;
      num += weight * c.percent;
      den += weight;
    }
    weighted = den > 0 ? round(num / den) : null;
  }
  return {
    points_percent: possible > 0 ? round((earned / possible) * 100) : null,
    earned: round(earned, 2),
    possible: round(possible, 2),
    assignments_counted: n,
    categories,
    category_weighted_percent: weighted,
  };
}

export interface WhatIfResult {
  before: Calc;
  after: Calc;
  delta_points_percent: number | null;
  delta_category_weighted: number | null;
  applied: string[];
  warnings: string[];
}

export function whatIf(list: Assignment[], hypos: Hypothetical[], categoryWeights?: Record<string, number>): WhatIfResult {
  const warnings: string[] = [];
  const applied: string[] = [];
  let working = [...list];
  hypos.forEach((h, i) => {
    const label = h.name ?? `hypothetical ${i + 1}`;
    if (h.replaces) {
      const q = h.replaces.toLowerCase();
      const idx = working.findIndex((a) => a.name.toLowerCase().includes(q));
      if (idx < 0) warnings.push(`No existing assignment matched "${h.replaces}" to replace; "${label}" was added instead.`);
      else {
        applied.push(`replaced "${working[idx].name}" with ${h.score}/${h.points_possible}`);
        working.splice(idx, 1);
      }
    } else applied.push(`added ${label}: ${h.score}/${h.points_possible}`);
    working.push({
      name: label,
      due: null,
      category: h.category ?? null,
      type: "POINTS",
      score: h.score,
      points_possible: h.points_possible,
      percent: h.points_possible > 0 ? round((h.score / h.points_possible) * 100) : null,
      letter: null,
      weight: 1,
      counted: true,
      status: "scored",
      flags: [],
    });
    if (h.category && !list.some((a) => a.category?.toLowerCase() === h.category!.toLowerCase())) {
      warnings.push(`Category "${h.category}" does not exist among the current assignments.`);
    }
  });
  const before = calculate(list, categoryWeights);
  const after = calculate(working, categoryWeights);
  const d = (a: number | null, b: number | null) => (a !== null && b !== null ? round(b - a) : null);
  return {
    before,
    after,
    delta_points_percent: d(before.points_percent, after.points_percent),
    delta_category_weighted: d(before.category_weighted_percent, after.category_weighted_percent),
    applied,
    warnings,
  };
}

// ---------- GPA ----------

const SCALE: Record<string, number> = {
  "A+": 4, A: 4, "A-": 3.7,
  "B+": 3.3, B: 3, "B-": 2.7,
  "C+": 2.3, C: 2, "C-": 1.7,
  "D+": 1.3, D: 1, "D-": 0.7,
  F: 0,
};

export const isWeightedCourse = (name: string): boolean => /\bAP\b|\bhonors?\b/i.test(name);

export interface GpaEntry {
  group: string;
  term: string;
  course: string;
  grade: string;
  points: number;
  weight_bonus: number;
  credit: number;
}

export interface GpaResult {
  gpa: number | null;
  weighted: boolean;
  courses_counted: number;
  credit_hours: number;
  skipped: string[];
  by_group: { group: string; gpa: number | null; courses: number }[];
}

export function estimateGpa(groups: { group: string; terms: TermBlock[] }[], weighted: boolean): GpaResult {
  const entries: GpaEntry[] = [];
  const skipped: string[] = [];
  for (const g of groups) {
    for (const t of g.terms) {
      for (const c of t.courses) {
        const letter = (c.grade ?? "").toUpperCase().replace(/\s+/g, "");
        const base = SCALE[letter];
        if (base === undefined) {
          if (letter) skipped.push(`${c.course} (${t.term}): grade "${c.grade}" not on the 4.0 scale`);
          continue;
        }
        const bonus = weighted && isWeightedCourse(c.course) && base > 0 ? 1 : 0;
        entries.push({ group: g.group, term: t.term, course: c.course, grade: letter, points: base, weight_bonus: bonus, credit: c.credit && c.credit > 0 ? c.credit : 1 });
      }
    }
  }
  const avg = (list: GpaEntry[]) => {
    const cr = list.reduce((s, e) => s + e.credit, 0);
    return cr > 0 ? round(list.reduce((s, e) => s + (e.points + e.weight_bonus) * e.credit, 0) / cr, 2) : null;
  };
  const names = [...new Set(entries.map((e) => e.group))];
  return {
    gpa: avg(entries),
    weighted,
    courses_counted: entries.length,
    credit_hours: round(entries.reduce((s, e) => s + e.credit, 0), 2),
    skipped,
    by_group: names.map((group) => {
      const list = entries.filter((e) => e.group === group);
      return { group, gpa: avg(list), courses: list.length };
    }),
  };
}
