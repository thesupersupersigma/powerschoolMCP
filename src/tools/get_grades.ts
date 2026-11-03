import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetGrades({ server, ps }: ToolContext) {
  server.registerTool(
    "get_grades",
    {
      title: "Current grades",
      description:
        "Current letter grade and percent for every class in the active term (from the PowerSchool home page), plus absences and tardies. Also lists the other terms with any grade they already have.",
      inputSchema: { student: z.string().optional().describe(STUDENT_DESC) },
      annotations: READ_ONLY,
    },
    safe(async ({ student }) => {
      const s = await ps.activeStudent(student);
      const home = await ps.home();
      return {
        student: s.name,
        classes: home.courses.map((c) => {
          const cur = ps.currentCell(c);
          return {
            class: c.name,
            period: c.expression,
            teacher: c.teacher,
            term: cur?.term ?? null,
            grade: cur?.letter ?? null,
            percent: cur?.percent ?? null,
            graded: cur?.has_grade ?? false,
            other_terms: c.grades.filter((g) => g !== cur && g.has_grade).map((g) => ({ term: g.term, grade: g.letter, percent: g.percent })),
            absences: c.absences,
            tardies: c.tardies,
          };
        }),
      };
    }),
  );
}
