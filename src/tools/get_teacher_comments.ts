import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetTeacherComments({ server, ps }: ToolContext) {
  server.registerTool(
    "get_teacher_comments",
    {
      title: "Teacher comments",
      description: "Teacher comments per class for a reporting term (empty when teachers have not written any).",
      inputSchema: {
        student: z.string().optional().describe(STUDENT_DESC),
        term: z.string().optional().describe("Grade column such as S1 or P2. Default: the portal's current term"),
      },
      annotations: READ_ONLY,
    },
    safe(async ({ student, term }) => {
      const s = await ps.activeStudent(student);
      const comments = await ps.teacherComments(s, term);
      return { student: s.name, term: term ?? "current", with_comments: comments.filter((c) => c.comment).length, comments };
    }),
  );
}
