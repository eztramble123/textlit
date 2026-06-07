// Decides whether a request needs a scoped, one-time confirmation before Textlit
// acts. Per the spec we confirm ONLY for: destructive actions, publishing with
// costs, secrets, payments, or external integrations. Everything else proceeds
// without friction. The returned `reason` is specific so the confirmation
// question names the exact action rather than asking a vague "are you sure?".

export type ConfirmCategory =
  | "destructive"
  | "publish_cost"
  | "secrets"
  | "payments"
  | "external_integration";

export interface ConfirmDecision {
  required: boolean;
  category: ConfirmCategory | null;
  reason: string | null;
}

interface Matcher {
  category: ConfirmCategory;
  patterns: RegExp[];
  reason: string;
}

const MATCHERS: Matcher[] = [
  {
    category: "destructive",
    patterns: [/\bdelete\b/, /\bwipe\b/, /\berase\b/, /\bdestroy\b/, /\bstart over\b/, /\breset everything\b/, /\bremove everything\b/, /\btear down\b/, /\bdrop the (database|project)\b/],
    reason: "This looks destructive (it would delete or reset work)",
  },
  {
    category: "payments",
    patterns: [/\bstripe\b/, /\bpayment[s]?\b/, /\bcheckout\b/, /\bcredit card\b/, /\bpaywall\b/, /\bsubscription\b/, /\bbilling\b/, /\bcharge (the |a )?(user|customer|card)\b/, /\baccept money\b/],
    reason: "This involves payments",
  },
  {
    category: "secrets",
    patterns: [/\bapi key\b/, /\bsecret[s]?\b/, /\baccess token\b/, /\bcredential[s]?\b/, /\bpassword\b/, /\benv(ironment)? var(iable)?\b/, /\bprivate key\b/],
    reason: "This involves secrets or credentials",
  },
  {
    category: "external_integration",
    patterns: [/\bintegrat(e|ion)\b/, /\bconnect (to|with)\b/, /\boauth\b/, /\bthird[- ]party\b/, /\bsend (an )?email\b/, /\btwilio\b/, /\bsendgrid\b/, /\bopenai\b/, /\bexternal (api|service)\b/, /\bweb ?hook to\b/],
    reason: "This connects to an external service",
  },
  {
    category: "publish_cost",
    patterns: [/\bpublish\b/, /\bdeploy\b/, /\bgo live\b/, /\bmake it (public|live)\b/, /\bcustom domain\b/, /\bproduction\b/, /\breserved vm\b/, /\bupgrade (the )?plan\b/],
    reason: "This would publish/deploy your creation, which may incur hosting costs",
  },
];

export const detectConfirmation = (prompt: string): ConfirmDecision => {
  const t = prompt.toLowerCase();
  for (const m of MATCHERS) {
    if (m.patterns.some((re) => re.test(t))) {
      return { required: true, category: m.category, reason: m.reason };
    }
  }
  return { required: false, category: null, reason: null };
};
