import { READ_ONLY, ok, type ToolContext } from "./util.js";

export function registerSessionStatus({ server, ps }: ToolContext) {
  server.registerTool(
    "session_status",
    {
      title: "PowerSchool session status",
      description:
        "Whether the PowerSchool login is alive, how many seconds of idle time remain, and which student is active. When logged out, tell the user to run ps-login on their PC. Does not extend the session.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      try {
        return ok(await ps.status());
      } catch (e) {
        return ok({ logged_in: false, message: String((e as Error).message) });
      }
    },
  );
}
