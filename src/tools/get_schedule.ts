import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetSchedule({ server, ps }: ToolContext) {
  server.registerTool(
    "get_schedule",
    {
      title: "Class schedule",
      description: "The student's schedule: this week's bell schedule by day with times, and the period matrix with teacher, room and term for each class.",
      inputSchema: { student: z.string().optional().describe(STUDENT_DESC) },
      annotations: READ_ONLY,
    },
    safe(async ({ student }) => {
      const s = await ps.activeStudent(student);
      return { student: s.name, ...(await ps.schedule(s)) };
    }),
  );
}
