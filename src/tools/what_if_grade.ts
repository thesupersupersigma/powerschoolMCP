import { z } from "zod";
import { calculate, whatIf } from "../ps/calc.js";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerWhatIfGrade({ server, ps }: ToolContext) {
  server.registerTool(
    "what_if_grade",
    {
      title: "What-if grade",
      description:
        "Recompute a class percent after hypothetical scores, using points-based math on the real assignment data (sum of score x weight over points x weight; exempt, uncounted and unscored items excluded; missing items count as 0 only if scored 0 by the teacher). Each hypothetical either adds a new assignment or, with `replaces`, swaps an existing one. If you know the class's category weights, pass `category_weights` for a weighted result. The output states its assumptions and compares against the portal's reported percent.",
      inputSchema: {
        course: z.string().min(1).describe("Class name (fuzzy) or period number"),
        hypotheticals: z
          .array(
            z.object({
              name: z.string().optional(),
              score: z.number().min(0).describe("Points earned"),
              points_possible: z.number().positive().describe("Points possible"),
              category: z.string().optional().describe("Category name, as shown in get_class_scores"),
              replaces: z.string().optional().describe("Existing assignment (name substring) this score replaces"),
            }),
          )
          .min(1)
          .max(20),
        category_weights: z.record(z.string(), z.number().min(0)).optional().describe("Optional {category: weight} if the class weights categories"),
        term: z.string().optional().describe("Grade column, e.g. P1, S1. Default: current term"),
        student: z.string().optional().describe(STUDENT_DESC),
      },
      annotations: READ_ONLY,
    },
    safe(async ({ course, hypotheticals, category_weights, term, student }) => {
      const s = await ps.activeStudent(student);
      const { course: c } = await ps.resolveCourse(course);
      const cell = ps.cellFor(c, term);
      const list = await ps.assignmentsFor(c, cell);
      if (!list.length) throw new Error(`No assignment data for ${c.name} in ${cell.term}, so a what-if cannot be computed.`);
      const result = whatIf(list, hypotheticals, category_weights);
      const reported = cell.percent;
      const base = calculate(list).points_percent;
      const assumptions = [
        "Points-based: sum(score x weight) / sum(points x weight) over counted, non-exempt, scored assignments.",
        "Category weights are NOT exposed by PowerSchool's lookup, so category weighting is ignored unless you pass category_weights.",
        "Unscored assignments (no score yet) are excluded, as are exempt and not-counted ones.",
        "Teacher rounding rules, dropped lowest scores and extra credit policies are not modelled.",
      ];
      const warnings = [...result.warnings];
      if (reported !== null && base !== null && Math.abs(reported - base) > 1.5 && !category_weights) {
        warnings.push(`Computed current percent (${base}) differs from the portal's (${reported}); this class probably uses category weighting. Pass category_weights for a closer estimate.`);
      }
      return {
        student: s.name,
        class: c.name,
        term: cell.term,
        reported_percent: reported,
        reported_grade: cell.letter,
        ...result,
        warnings,
        assumptions,
      };
    }),
  );
}
