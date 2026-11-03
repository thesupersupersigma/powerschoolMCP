import { z } from "zod";
import { estimateGpa } from "../ps/calc.js";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerEstimateGpa({ server, ps }: ToolContext) {
  server.registerTool(
    "estimate_gpa",
    {
      title: "Estimate GPA",
      description:
        "ESTIMATED GPA computed locally from stored term grades on a 4.0 scale (A=4.0 ... F=0, plus/minus steps), credit-hour weighted. With weighted=true, courses whose name contains AP or Honors get +1. This is an estimate, NOT the official GPA: the district's own scale, course weights and rounding may differ.",
      inputSchema: {
        student: z.string().optional().describe(STUDENT_DESC),
        weighted: z.boolean().default(false).describe("Add +1 for courses with AP or Honors in the name"),
      },
      annotations: READ_ONLY,
    },
    safe(async ({ student, weighted }) => {
      const s = await ps.activeStudent(student);
      const result = estimateGpa(await ps.gradeHistory(s), weighted ?? false);
      return {
        student: s.name,
        estimate_only: true,
        disclaimer: "This GPA is an estimate computed from stored term grades. It is not the official GPA and may differ from the school's calculation.",
        method: "4.0 scale with +/- steps; each term-course counted once, weighted by credit hours (1 if none listed); " + (weighted ? "+1 for AP/Honors names (not applied to an F)." : "unweighted."),
        ...result,
      };
    }),
  );
}
