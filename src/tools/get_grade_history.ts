import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetGradeHistory({ server, ps }: ToolContext) {
  server.registerTool(
    "get_grade_history",
    {
      title: "Grade history",
      description: "Stored final grades for every term PowerSchool has on file (current and prior years): course, letter grade, percent, citizenship, credit hours.",
      inputSchema: { student: z.string().optional().describe(STUDENT_DESC) },
      annotations: READ_ONLY,
    },
    safe(async ({ student }) => {
      const s = await ps.activeStudent(student);
      return { student: s.name, history: await ps.gradeHistory(s) };
    }),
  );
}
