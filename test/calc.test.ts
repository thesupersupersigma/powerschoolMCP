import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { calculate, estimateGpa, whatIf } from "../src/ps/calc.js";
import { normalizeAssignments } from "../src/ps/assignments.js";
import { matchCourse } from "../src/ps/match.js";
import { TtlCache } from "../src/ps/cache.js";
import { parseTermGrades } from "../src/ps/parsers/termgrades.js";

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const list = normalizeAssignments(JSON.parse(fx("lookup.json")));

describe("calculate / what_if_grade", () => {
  it("computes a points-based percent, excluding exempt, unscored and collected items", () => {
    const c = calculate(list);
    // Quiz 18/20 + Test 80/100 + Homework 0/10 (missing scored 0) + Essay 40/50 = 138/180
    expect(c.earned).toBe(138);
    expect(c.possible).toBe(180);
    expect(c.points_percent).toBe(76.7);
    expect(c.assignments_counted).toBe(4);
  });
  it("breaks down by category and supports user-supplied category weights", () => {
    const c = calculate(list, { Quizzes: 20, Tests: 70, Homework: 10 });
    expect(c.categories.find((x) => x.category === "Tests")).toMatchObject({ earned: 120, possible: 150, percent: 80 });
    // 0.2*90 + 0.7*80 + 0.1*0 = 74
    expect(c.category_weighted_percent).toBe(74);
  });
  it("adds a hypothetical and reports the delta", () => {
    const r = whatIf(list, [{ name: "Final", score: 90, points_possible: 100, category: "Tests" }]);
    expect(r.after.points_percent).toBe(81.4); // 228/280
    expect(r.delta_points_percent).toBe(4.7);
    expect(r.applied[0]).toMatch(/added Final/);
  });
  it("replaces an existing assignment", () => {
    const r = whatIf(list, [{ score: 10, points_possible: 10, replaces: "homework" }]);
    expect(r.after.points_percent).toBe(82.2); // 148/180
    expect(r.applied[0]).toMatch(/replaced "Homework 4"/);
  });
  it("warns on unmatched replacements and unknown categories", () => {
    const r = whatIf(list, [{ score: 5, points_possible: 5, replaces: "nonexistent", category: "Imaginary" }]);
    expect(r.warnings.join(" ")).toMatch(/No existing assignment matched/);
    expect(r.warnings.join(" ")).toMatch(/Imaginary/);
  });
  it("handles empty input", () => {
    expect(calculate([]).points_percent).toBeNull();
  });
});

describe("estimate_gpa", () => {
  const groups = [{ group: "current", terms: parseTermGrades(fx("termgrades.html")).terms }];
  it("computes an unweighted credit-weighted GPA and reports skipped grades", () => {
    const r = estimateGpa(groups, false);
    // B+ 3.3, A- 3.7, A 4.0, B 3.0, C 2.0 (P skipped) -> 16.0 / 5
    expect(r.courses_counted).toBe(5);
    expect(r.gpa).toBe(3.2);
    expect(r.skipped.join(" ")).toMatch(/"P"/);
  });
  it("adds +1 for AP and Honors names when weighted", () => {
    const r = estimateGpa(groups, true);
    // AP A +1, AP B +1, Honors C +1 -> (16 + 3) / 5
    expect(r.gpa).toBe(3.8);
    expect(r.weighted).toBe(true);
  });
  it("never adds the bonus to an F", () => {
    const f = estimateGpa([{ group: "x", terms: [{ term: "S1", courses: [{ course: "AP Thing", grade: "F", percent: 40, citizenship: null, credit: 1 }] }] }], true);
    expect(f.gpa).toBe(0);
  });
  it("returns null with no data", () => {
    expect(estimateGpa([], false).gpa).toBeNull();
  });
});

describe("course matching", () => {
  const courses = [
    { name: "Fake Algebra II (F)", expression: "1(S)" },
    { name: "AP Fake History (F)", expression: "2(S)" },
    { name: "Fake Gym (F)", expression: "3(G)" },
    { name: "Fake Gym Lab (F)", expression: "4(S)" },
  ];
  it("matches by fuzzy name, period number and exact name", () => {
    expect(matchCourse("algebra", courses).match?.name).toBe("Fake Algebra II (F)");
    expect(matchCourse("history", courses).match?.name).toBe("AP Fake History (F)");
    expect(matchCourse("period 2", courses).match?.name).toBe("AP Fake History (F)");
    expect(matchCourse("3", courses).match?.name).toBe("Fake Gym (F)");
    expect(matchCourse("Fake Gym", courses).match?.name).toBe("Fake Gym (F)");
  });
  it("reports ambiguity and misses", () => {
    expect(matchCourse("fake", courses).ambiguous).toBe(true);
    expect(matchCourse("quantum", courses).match).toBeUndefined();
  });
});

describe("cache", () => {
  it("caches, de-duplicates in-flight calls and skips errors", async () => {
    const c = new TtlCache(60_000);
    let n = 0;
    const f = async () => ++n;
    const [a, b] = await Promise.all([c.wrap("k", f), c.wrap("k", f)]);
    expect([a, b, await c.wrap("k", f)]).toEqual([1, 1, 1]);
    await expect(c.wrap("bad", async () => { throw new Error("x"); })).rejects.toThrow();
    expect(await c.wrap("bad", async () => "fine")).toBe("fine");
    expect(await new TtlCache(0).wrap("z", async () => ++n)).toBe(2);
  });
});
