import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifySendblueSignature } from "../src/channel/sendblue/signature.ts";
import {
  isSmsFallback,
  normalizeInbound,
  SendblueWebhookSchema,
} from "../src/channel/sendblue/payloads.ts";
import { SendblueChannelProvider } from "../src/channel/sendblue/provider.ts";
import { OWNER, SECRET, rawRequest, signedRequest, silentLogger, testConfig } from "./helpers.ts";

test("shared-secret signature: accepts matching, rejects mismatch", () => {
  assert.equal(verifySendblueSignature("shared", SECRET, "{}", SECRET).valid, true);
  assert.equal(verifySendblueSignature("shared", SECRET, "{}", "wrong").valid, false);
  assert.equal(verifySendblueSignature("shared", SECRET, "{}", undefined).valid, false);
});

test("signature check is 'skipped' when no secret is configured", () => {
  const r = verifySendblueSignature("shared", "", "{}", undefined);
  assert.equal(r.skipped, true);
  assert.equal(r.valid, true);
});

test("hmac signature: accepts correct digest, rejects tampered body", () => {
  const body = JSON.stringify({ a: 1 });
  const digest = createHmac("sha256", SECRET).update(body, "utf8").digest("hex");
  assert.equal(verifySendblueSignature("hmac", SECRET, body, digest).valid, true);
  assert.equal(verifySendblueSignature("hmac", SECRET, body, `sha256=${digest}`).valid, true);
  assert.equal(verifySendblueSignature("hmac", SECRET, body + "x", digest).valid, false);
});

test("normalizeInbound maps Sendblue fields to the internal shape", () => {
  const p = SendblueWebhookSchema.parse({
    content: "hi there",
    from_number: "+1 (555) 555-0123",
    to_number: "+15555559999",
    message_handle: "mh_1",
    media_url: "https://x/img.png",
  });
  const m = normalizeInbound(p);
  assert.equal(m.text, "hi there");
  assert.equal(m.senderId, OWNER); // normalized E.164
  assert.equal(m.providerMessageId, "mh_1");
  assert.deepEqual(m.mediaUrls, ["https://x/img.png"]);
});

test("isSmsFallback detects downgrades", () => {
  assert.equal(isSmsFallback(SendblueWebhookSchema.parse({ was_downgraded: true })), true);
  assert.equal(isSmsFallback(SendblueWebhookSchema.parse({ service: "SMS" })), true);
  assert.equal(isSmsFallback(SendblueWebhookSchema.parse({ service: "iMessage" })), false);
});

test("provider rejects a bad signature", () => {
  const provider = new SendblueChannelProvider(testConfig(), silentLogger);
  const res = provider.verifyAndParseInbound(
    rawRequest({ message_handle: "x", from_number: OWNER }, { "sb-signing-secret": "nope" }),
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, "bad_signature");
});

test("provider ignores outbound echoes on the receive endpoint", () => {
  const provider = new SendblueChannelProvider(testConfig(), silentLogger);
  const res = provider.verifyAndParseInbound(
    signedRequest({ message_handle: "x", from_number: OWNER, is_outbound: true }),
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, "ignored");
});

test("provider parses a valid signed inbound message", () => {
  const provider = new SendblueChannelProvider(testConfig(), silentLogger);
  const res = provider.verifyAndParseInbound(
    signedRequest({ message_handle: "mh_42", from_number: OWNER, content: "build a game" }),
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.message.text, "build a game");
    assert.equal(res.message.providerMessageId, "mh_42");
  }
});

test("provider parseStatus surfaces SMS fallback", () => {
  const provider = new SendblueChannelProvider(testConfig(), silentLogger);
  const res = provider.parseStatus(
    signedRequest({ message_handle: "mh_9", status: "DELIVERED", was_downgraded: true }),
  );
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.update.isSmsFallback, true);
});

test("real Sendblue payload with null fields parses (regression: 400 bug)", () => {
  // Sendblue sends many fields as JSON null. The schema must accept them or the
  // whole inbound webhook 400s and the user never gets a reply.
  const provider = new SendblueChannelProvider(testConfig(), silentLogger);
  const res = provider.verifyAndParseInbound(
    signedRequest({
      content: "make me a presentation about whales",
      from_number: OWNER,
      message_handle: "mh_real",
      is_outbound: false,
      was_downgraded: null,
      error_code: null,
      error_message: null,
      error_reason: null,
      service: null,
      media_url: null,
      send_style: "",
      group_id: "",
      participants: [],
      opted_out: false,
    }),
  );
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.message.text, "make me a presentation about whales");
    assert.equal(res.message.senderId, OWNER);
  }
});
