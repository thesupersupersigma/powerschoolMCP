import { registerEstimateGpa } from "./estimate_gpa.js";
import { registerGetAttendance } from "./get_attendance.js";
import { registerGetClassScores } from "./get_class_scores.js";
import { registerGetGradeHistory } from "./get_grade_history.js";
import { registerGetGrades } from "./get_grades.js";
import { registerGetMissing } from "./get_missing.js";
import { registerGetSchedule } from "./get_schedule.js";
import { registerGetTeacherComments } from "./get_teacher_comments.js";
import { registerListStudents } from "./list_students.js";
import { registerSessionStatus } from "./session_status.js";
import { registerWhatIfGrade } from "./what_if_grade.js";
import type { ToolContext } from "./util.js";

export const TOOL_NAMES = [
  "session_status", "list_students", "get_grades", "get_class_scores", "get_missing", "get_attendance",
  "get_schedule", "get_grade_history", "get_teacher_comments", "estimate_gpa", "what_if_grade",
] as const;

export function registerTools(ctx: ToolContext): void {
  registerSessionStatus(ctx);
  registerListStudents(ctx);
  registerGetGrades(ctx);
  registerGetClassScores(ctx);
  registerGetMissing(ctx);
  registerGetAttendance(ctx);
  registerGetSchedule(ctx);
  registerGetGradeHistory(ctx);
  registerGetTeacherComments(ctx);
  registerEstimateGpa(ctx);
  registerWhatIfGrade(ctx);
}
