import { test } from "node:test";
import assert from "node:assert/strict";
import { OWNER, buildSendblueHarness, drainWorker, sendbluePayload, signedRequest } from "./helpers.ts";

// These exercise the real Sendblue parsing + signature path and the real send
// client (over a recording fetch). They are the automated stand-ins for the
// spec's physical-iPhone acceptance tests.

test("an iMessage from the owner gets a blue reply and a finished creation", async () => {
  const h = buildSendblueHarness();
  const res = await h.service.handleReceive(
    signedRequest(sendbluePayload({ content: "Build a tip calculator website", message_handle: "mh-1" })),
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.action, "create");

  // The acknowledgement went out via the Sendblue send API (blue reply).
  assert.equal(h.sends.length, 1);
  const ack = h.sends[0]!;
  assert.match(ack.url, /\/api\/send-message$/);
  assert.equal(ack.headers["sb-api-key-id"], "key");
  assert.equal(ack.body.number, OWNER);
  assert.match(String(ack.body.content), /building your app/i);

  // After the worker runs, the completion carries the shareable URL.
  await drainWorker(h.service);
  const completion = h.sends.at(-1)!;
  assert.match(String(completion.body.content), /replit\.com/);
});

test("duplicate Sendblue webhooks create exactly one project", async () => {
  const h = buildSendblueHarness();
  const payload = sendbluePayload({ content: "Build a tip calculator website", message_handle: "dup-x" });
  await h.service.handleReceive(signedRequest(payload));
  const second = await h.service.handleReceive(signedRequest(payload));
  assert.equal(second.body.status, "duplicate");
  assert.equal((await h.store.listProjects(OWNER)).length, 1);
});

test("an unauthorized number is rejected with no reply", async () => {
  const h = buildSendblueHarness();
  const res = await h.service.handleReceive(
    signedRequest(sendbluePayload({ from_number: "+19998887777", content: "build a game" })),
  );
  assert.equal(res.body.status, "rejected");
  assert.equal(h.sends.length, 0);
});

test("SMS fallback on a delivery status is detected and recorded", async () => {
  const h = buildSendblueHarness();
  const res = await h.service.handleStatus(
    signedRequest(
      sendbluePayload({ message_handle: "s1", status: "DELIVERED", was_downgraded: true, is_outbound: true }),
    ),
  );
  assert.equal(res.body.smsFallback, true);
  const delivery = await h.store.getDelivery("s1");
  assert.equal(delivery!.isSmsFallback, true);
});

test("artifact types route, build, and return a shareable URL", async () => {
  const cases: Array<[string, string]> = [
    ["Make a lesson presentation about fractions", "slides"],
    ["Make an animated story about a brave fox", "animation"],
    ["Build a snake game", "game"],
    ["Make a mobile app for my iphone to log workouts", "mobile_app"],
    ["Build me a budget spreadsheet", "spreadsheet"],
    ["Design a logo for my coffee shop", "design"],
  ];
  for (const [content, type] of cases) {
    const h = buildSendblueHarness();
    await h.service.handleReceive(signedRequest(sendbluePayload({ content })));
    await drainWorker(h.service);
    const [project] = await h.store.listProjects(OWNER);
    assert.equal(project!.artifactType, type, content);
    assert.ok(project!.shareUrl, content);
  }
});
