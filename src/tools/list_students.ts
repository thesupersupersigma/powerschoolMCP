import { READ_ONLY, safe, type ToolContext } from "./util.js";

export function registerListStudents({ server, ps }: ToolContext) {
  server.registerTool(
    "list_students",
    {
      title: "List students",
      description: "Students on the PowerSchool account, with the index to pass as the `student` argument. `active` marks the student whose grade pages the portal is showing.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    safe(async () => (await ps.students()).map(({ index, name, grade_level, active }) => ({ index, name, grade_level, active }))),
  );
}
