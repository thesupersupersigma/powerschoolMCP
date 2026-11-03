import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PsService } from "../ps/service.js";

export interface ToolContext {
  server: McpServer;
  ps: PsService;
}

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data) }],
});

export const fail = (e: unknown) => {
  const name = (e as Error)?.name ?? "Error";
  const message = String((e as Error)?.message ?? e);
  const hint = name === "SessionExpiredError" ? " [session_expired]" : "";
  return { isError: true, content: [{ type: "text" as const, text: `${message}${hint}` }] };
};

/** Wraps a handler so every tool returns compact JSON or a clear error. */
export const safe =
  <A,>(fn: (a: A) => Promise<unknown>) =>
  async (a: A) => {
    try {
      return ok(await fn(a));
    } catch (e) {
      return fail(e);
    }
  };

export const STUDENT_DESC = "Student to use: name, or index from list_students. Defaults to PS_DEFAULT_STUDENT, else the student PowerSchool shows.";
