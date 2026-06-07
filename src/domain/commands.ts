// Parsing for the optional project-control commands (NEW, PROJECTS, USE, STATUS)
// and for yes/no answers to a scoped confirmation. Commands are recognized
// case-insensitively as whole-message controls so ordinary creation prompts
// that merely contain these words are not hijacked.

export type Command =
  | { kind: "greeting" }
  | { kind: "new" }
  | { kind: "projects" }
  | { kind: "use"; ref: string }
  | { kind: "status" }
  | { kind: "help" }
  | { kind: "cancel" };

// Recognize a command only when the whole message is the control keyword (or
// `USE <single-token>`). This deliberately avoids hijacking ordinary creation
// prompts that merely begin with one of these words — e.g. "Status dashboard for
// my team" is a creation request, not the STATUS command, and "Use AI to
// summarize my notes" is a creation request, not USE.
const USE_RE = /^use\s+(\S+)$/i;

export const parseCommand = (text: string): Command | null => {
  const whole = text.trim().replace(/[.!?]+$/, "");
  const lower = whole.toLowerCase();

  if (
    lower === "hi" ||
    lower === "hello" ||
    lower === "hey" ||
    lower === "yo" ||
    lower === "hi textlit" ||
    lower === "hello textlit" ||
    lower === "hey textlit" ||
    lower === "hey there" ||
    lower === "hello there" ||
    lower === "good morning" ||
    lower === "good afternoon" ||
    lower === "good evening"
  ) return { kind: "greeting" };

  if (
    lower === "new" ||
    lower === "new project" ||
    lower === "start new" ||
    lower === "make a new project" ||
    lower === "fresh start" ||
    lower === "start over"
  ) return { kind: "new" };
  if (
    lower === "projects" ||
    lower === "project" ||
    lower === "list" ||
    lower === "my projects" ||
    lower === "show projects" ||
    lower === "list projects" ||
    lower === "creations" ||
    lower === "show my creations" ||
    lower === "my creations"
  )
    return { kind: "projects" };
  if (
    lower === "status" ||
    lower === "what is the status" ||
    lower === "whats the status" ||
    lower === "what's the status" ||
    lower === "is it done" ||
    lower === "is it ready" ||
    lower === "are you done" ||
    lower === "how is it going" ||
    lower === "where is it" ||
    lower === "progress" ||
    lower === "link" ||
    lower === "send me the link" ||
    lower === "where is the link" ||
    lower === "show link" ||
    lower === "open it" ||
    lower === "preview" ||
    lower === "show preview"
  ) return { kind: "status" };
  if (
    lower === "help" ||
    lower === "help me" ||
    lower === "commands" ||
    lower === "?" ||
    lower === "what can you do" ||
    lower === "what do you do" ||
    lower === "what can you make" ||
    lower === "how does this work" ||
    lower === "how do i use this" ||
    lower === "what are your commands"
  ) return { kind: "help" };
  if (
    lower === "cancel" ||
    lower === "stop" ||
    lower === "never mind" ||
    lower === "nevermind" ||
    lower === "abort"
  ) return { kind: "cancel" };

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
