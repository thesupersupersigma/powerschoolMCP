export class PsError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "PsError";
  }
}

export class SessionExpiredError extends PsError {
  constructor(message = "No active PowerSchool session (missing or expired). Run ps-login on your PC (`npm run login` for local mode, `npm run login:server` for a deployed server) to sign in again.") {
    super(message, 401);
    this.name = "SessionExpiredError";
  }
}

export class BotChallengeError extends PsError {
  constructor() {
    super("PowerSchool returned a bot-protection challenge. Open the portal in a browser, then run ps-login again.", 403);
    this.name = "BotChallengeError";
  }
}

/** Thrown BEFORE any network call when a request is not on the read-only allowlist. */
export class AllowlistError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllowlistError";
  }
}

export class StudentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudentError";
  }
}
