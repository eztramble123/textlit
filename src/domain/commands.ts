// Parsing for the optional project-control commands (NEW, PROJECTS, USE, STATUS)
// and for yes/no answers to a scoped confirmation. Commands are recognized
// case-insensitively at the start of the message so ordinary creation prompts
// that merely contain these words are not hijacked.

export type Command =
  | { kind: "new" }
  | { kind: "projects" }
  | { kind: "use"; ref: string }
  | { kind: "status" }
  | { kind: "help" };

// Recognize a command only when the whole message is the control keyword (or
// `USE <single-token>`). This deliberately avoids hijacking ordinary creation
// prompts that merely begin with one of these words — e.g. "Status dashboard for
// my team" is a creation request, not the STATUS command, and "Use AI to
// summarize my notes" is a creation request, not USE.
const USE_RE = /^use\s+(\S+)$/i;

export const parseCommand = (text: string): Command | null => {
  const whole = text.trim().replace(/[.!?]+$/, "");
  const lower = whole.toLowerCase();

  if (lower === "new" || lower === "new project" || lower === "start over") return { kind: "new" };
  if (lower === "projects" || lower === "project" || lower === "list" || lower === "my projects")
    return { kind: "projects" };
  if (lower === "status") return { kind: "status" };
  if (lower === "help" || lower === "commands" || lower === "?") return { kind: "help" };

  const use = USE_RE.exec(whole);
  if (use) return { kind: "use", ref: use[1]! };

  return null;
};

const YES = new Set([
  "yes", "y", "yeah", "yep", "yup", "ok", "okay", "sure", "confirm", "confirmed",
  "go", "proceed", "do it", "go ahead", "yes please", "please do",
]);
const NO = new Set([
  "no", "n", "nope", "nah", "cancel", "stop", "don't", "dont", "nevermind",
  "never mind", "abort", "no thanks",
]);

export const parseAffirmation = (text: string): "yes" | "no" | null => {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  // Lenient prefix checks for natural phrasing.
  if (/^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm)\b/.test(t)) return "yes";
  if (/^(no|nope|nah|cancel|stop|don'?t|abort)\b/.test(t)) return "no";
  return null;
};
