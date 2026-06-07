// Channel-independent domain model. Nothing here knows about Sendblue or Replit;
// adapters translate to/from these shapes.

// The creation kinds Textlit can produce. Each maps to a Replit Agent
// `app_stack` (see replit/mcp.ts). We avoid TS `enum` (not erasable) in favor of
// a const tuple + union so the code runs under Node's native type stripping with
// no build step.
export const ARTIFACT_TYPES = [
  "slides",
  "animation",
  "app",
  "mobile_app",
  "game",
  "document",
  "spreadsheet",
  "dataviz",
  "design",
] as const;
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];

export const ARTIFACT_LABELS: Record<ArtifactType, string> = {
  slides: "presentation",
  animation: "animation",
  app: "app",
  mobile_app: "mobile app",
  game: "game",
  document: "document",
  spreadsheet: "spreadsheet",
  dataviz: "data visualization",
  design: "design",
};

// A message after it has been verified and normalized out of a provider payload.
export interface NormalizedInbound {
  channel: string; // e.g. "sendblue"
  providerMessageId: string; // Sendblue message_handle — the dedup key
  senderId: string; // normalized E.164 of the human
  recipientId: string; // our Sendblue number
  text: string;
  mediaUrls: string[];
  receivedAt: string; // ISO-8601
  raw: unknown; // original payload, retained for audit
}

// A message Textlit wants to send back to the user.
export interface OutboundMessage {
  toId: string;
  text?: string;
  mediaUrl?: string;
}

export interface SendResult {
  providerMessageId?: string;
  status?: string;
  raw?: unknown;
}

// Delivery/status callback, normalized. `isSmsFallback` captures a Sendblue
// downgrade from iMessage to SMS.
export interface DeliveryUpdate {
  channel: string;
  providerMessageId: string;
  status: string; // QUEUED | SENT | DELIVERED | ERROR | ...
  isSmsFallback: boolean;
  errorCode?: string;
  errorMessage?: string;
  raw: unknown;
}

// The internal creation request described in the spec's Interfaces section.
export interface CreationRequest {
  artifactType: ArtifactType;
  prompt: string;
  activeProjectId: string | null;
  senderId: string;
}
