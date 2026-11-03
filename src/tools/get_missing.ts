import { z } from "zod";
import { READ_ONLY, STUDENT_DESC, safe, type ToolContext } from "./util.js";

export function registerGetMissing({ server, ps }: ToolContext) {
  server.registerTool(
    "get_missing",
    {
      title: "Missing and late assignments",
      description: "Every assignment flagged missing or late across all classes in the current term. Loads each class once, so it can take several seconds.",
      inputSchema: { student: z.string().optional().describe(STUDENT_DESC) },
      annotations: READ_ONLY,
    },
    safe(async ({ student }) => {
      const s = await ps.activeStudent(student);
      const home = await ps.home();
      const items: Record<string, unknown>[] = [];
      const skipped: string[] = [];
      for (const c of home.courses) {
        const cell = ps.currentCell(c);
        if (!cell?.link) continue;
        try {
          const list = await ps.assignmentsFor(c, cell);
          for (const a of list) {
            if (a.flags.includes("missing") || a.flags.includes("late")) {
              items.push({ class: c.name, term: cell.term, assignment: a.name, due: a.due, category: a.category, status: a.flags.includes("missing") ? "missing" : "late", score: a.score, points_possible: a.points_possible });
            }
          }
        } catch (e) {
          if ((e as Error).name === "SessionExpiredError") throw e;
          skipped.push(`${c.name}: ${(e as Error).message}`);
        }
      }
      items.sort((x, y) => String(y.due ?? "").localeCompare(String(x.due ?? "")));
      return { student: s.name, count: items.length, items, ...(skipped.length ? { skipped } : {}) };
    }),
  );
}
