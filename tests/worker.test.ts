import { test } from "node:test";
import assert from "node:assert/strict";
import { JobWorker } from "../src/worker/worker.ts";
import {
  OWNER,
  buildFakeHarness,
  drainWorker,
  normalizedInbound,
  rawRequest,
  silentLogger,
  type FakeHarness,
} from "./helpers.ts";

const post = (h: FakeHarness, text: string, overrides: Record<string, unknown> = {}) =>
  h.service.handleReceive(rawRequest(normalizedInbound({ text, ...overrides })));

test("a creation completes with a summary, link, and ready project", async () => {
  const h = buildFakeHarness();
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);

  const [project] = await h.store.listProjects(OWNER);
  assert.equal(project!.status, "ready");
  assert.match(project!.shareUrl!, /replit\.com/);
  assert.match(h.provider.lastText()!, /ready/i);
  assert.match(h.provider.lastText()!, /replit\.com/);
  assert.equal(h.replit.createCalls, 1);
});

test("each artifact type produces a Replit project and shareable URL", async () => {
  const cases: Array<[string, string]> = [
    ["Make a presentation about the solar system", "slides"],
    ["Create an animated explainer about photosynthesis", "animation"],
    ["Build a tip calculator website", "app"],
    ["Build an iPhone app to track my water intake", "mobile_app"],
  ];
  for (const [text, type] of cases) {
    const h = buildFakeHarness();
    await post(h, text);
    await drainWorker(h.service);
    const [project] = await h.store.listProjects(OWNER);
    assert.equal(project!.artifactType, type, text);
    assert.equal(project!.status, "ready", text);
    assert.ok(project!.shareUrl, `expected shareable URL for ${type}`);
  }
});

test("preview failure falls back to summary + link (no preview)", async () => {
  const h = buildFakeHarness({ replitOptions: { noPreview: true } });
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);

  const last = h.provider.sent.at(-1)!;
  assert.equal(last.mediaUrl, undefined); // text-only, not a media message
  assert.match(last.text!, /replit\.com/);
  assert.match(last.text!, /ready/i);
});

test("preview send failure also falls back to summary + link", async () => {
  const h = buildFakeHarness(); // preview present by default
  h.provider.sendMedia = async () => {
    throw new Error("media upload failed");
  };
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);
  // The fallback text still carries the link.
  assert.match(h.provider.lastText()!, /replit\.com/);
});

test("MCP timeout enters 'unknown' without a duplicate creation or retry", async () => {
  const h = buildFakeHarness({
    replitOptions: { hangCreate: true },
    configOverrides: { jobTimeoutMs: 30 },
  });
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);

  const [project] = await h.store.listProjects(OWNER);
  assert.equal(project!.status, "unknown");
  const jobs = await h.store.listJobsForProject(project!.id);
  assert.equal(jobs[0]!.status, "unknown");
  assert.equal(h.replit.createCalls, 1); // attempted exactly once, never retried
  assert.equal((await h.store.listProjects(OWNER)).length, 1); // no duplicate
  assert.match(h.provider.lastText()!, /didn't get a clear confirmation/i);
});

test("a failed mutation notifies the user and marks the project failed", async () => {
  const h = buildFakeHarness({ replitOptions: { failCreate: true } });
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);

  const [project] = await h.store.listProjects(OWNER);
  assert.equal(project!.status, "failed");
  assert.match(h.provider.lastText()!, /couldn't finish/i);
});

test("worker restart preserves queued work", async () => {
  const h = buildFakeHarness();
  await post(h, "Build a tip calculator website");

  // Simulate a crash BEFORE the original worker processed anything: the job is
  // durably queued in the store and was never claimed.
  const [project] = await h.store.listProjects(OWNER);
  const queued = await h.store.listJobsForProject(project!.id);
  assert.equal(queued[0]!.status, "queued");

  // A fresh worker instance (the "restarted" process) picks up the queued job.
  const restarted = new JobWorker({
    store: h.store,
    replit: h.replit,
    notifier: h.service.notifier,
    logger: silentLogger,
    timeoutMs: h.config.jobTimeoutMs,
    pollMs: h.config.workerPollMs,
    progressAfterMs: 10 ** 7,
  });
  assert.equal(await restarted.runOnce(), true);

  const after = await h.store.getProject(project!.id);
  assert.equal(after!.status, "ready");
  assert.equal(h.replit.createCalls, 1);
});

test("progress nudge is sent for slow builds", async () => {
  // progressAfterMs tiny + a build slower than that → a progress message appears
  // before completion.
  const h = buildFakeHarness({ replitOptions: { delayMs: 80 }, progressAfterMs: 10 });
  await post(h, "Build a tip calculator website");
  await drainWorker(h.service);
  assert.ok(h.provider.texts().some((t) => /still working/i.test(t)), "expected a progress nudge");
});
