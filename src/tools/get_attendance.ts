import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetAttendance({ server, ps }: ToolContext) {
  server.registerTool(
    "get_attendance",
    {
      title: "Attendance",
      description:
        "Absences and tardies with date, period, class, code and reason, from the attendance plugin; falls back to the attendance HTML grid if the plugin is unavailable. Optionally limit to a date range (YYYY-MM-DD).",
      inputSchema: {
        student: z.string().optional().describe(STUDENT_DESC),
        from: z.string().optional().describe("Start date, YYYY-MM-DD"),
        to: z.string().optional().describe("End date, YYYY-MM-DD"),
      },
      annotations: READ_ONLY,
    },
    safe(async ({ student, from, to }) => {
      const s = await ps.resolveStudent(student);
      return { student: s.name, ...(await ps.attendance(s, from, to)) };
    }),
  );
}
