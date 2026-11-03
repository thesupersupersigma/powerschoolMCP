import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetClassScores({ server, ps }: ToolContext) {
  server.registerTool(
    "get_class_scores",
    {
      title: "Class assignments and scores",
      description:
        "Assignments for one class with score, points possible, percent, due date, category and flags (missing, late, exempt, collected). `course` matches by fuzzy name or period number (e.g. \"bio\", \"3\", \"period 3\"). `term` is a grade column such as P1 or S1 (default: the current term). Stored-only terms (E1, E2, S2 once closed) usually return nothing.",
      inputSchema: {
        course: z.string().min(1).describe("Class name (fuzzy) or period number"),
        term: z.string().optional().describe("Grade column, e.g. P1, S1. Default: current term"),
        student: z.string().optional().describe(STUDENT_DESC),
      },
      annotations: READ_ONLY,
    },
    safe(async ({ course, term, student }) => {
      const s = await ps.activeStudent(student);
      const { course: c } = await ps.resolveCourse(course);
      const cell = ps.cellFor(c, term);
      const assignments = await ps.assignmentsFor(c, cell);
      return {
        student: s.name,
        class: c.name,
        term: cell.term,
        reported_grade: cell.letter,
        reported_percent: cell.percent,
        count: assignments.length,
        assignments,
        ...(assignments.length === 0 ? { note: "No assignment data came back for this term (future or stored-only terms have none)." } : {}),
      };
    }),
  );
}
