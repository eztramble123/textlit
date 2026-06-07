import { createHmac, timingSafeEqual } from "node:crypto";

export interface SignatureCheck {
  valid: boolean;
  skipped: boolean; // true when no secret is configured (dev only)
}

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
};

// Verifies the inbound webhook against the configured Sendblue signing secret.
//
// Sendblue's documented model is a *shared secret* echoed back in a request
// header (the spec names that header `sb-signing-secret`). We default to that
// ("shared" mode) and also support an HMAC-SHA256-of-body mode for deployments
// that prefer a true signature. When no secret is configured we skip the check
// and signal `skipped` so the caller can warn — never silently accept in prod.
export const verifySendblueSignature = (
  mode: "shared" | "hmac",
  secret: string,
  rawBody: string,
  header: string | undefined,
): SignatureCheck => {
  if (!secret) return { valid: true, skipped: true };
  if (!header) return { valid: false, skipped: false };

  if (mode === "shared") {
    return { valid: safeEqual(header.trim(), secret.trim()), skipped: false };
  }

  // hmac mode: compare hex digest, tolerating an optional "sha256=" prefix.
  const provided = header.trim().replace(/^sha256=/i, "");
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return { valid: safeEqual(provided, expected), skipped: false };
};
