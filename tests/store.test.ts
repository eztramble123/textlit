import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryStore } from "../src/store/memory.ts";
import type { NewJob } from "../src/store/types.ts";
import { OWNER } from "./helpers.ts";

const jobFor = (projectId: string, key: string): NewJob => ({
  projectId,
  type: "create",
  artifactType: "app",
  prompt: "p",
  idempotencyKey: key,
  originMessageId: "m",
});

test("recordInboundOnce dedupes by message id", async () => {
  const s = new InMemoryStore();
  assert.equal(await s.recordInboundOnce({ providerMessageId: "m1", senderId: OWNER }), true);
  assert.equal(await s.recordInboundOnce({ providerMessageId: "m1", senderId: OWNER }), false);
  assert.equal(await s.recordInboundOnce({ providerMessageId: "m2", senderId: OWNER }), true);
});

test("enqueueJob is idempotent on idempotencyKey", async () => {
  const s = new InMemoryStore();
  const p = await s.createProject({ ownerId: OWNER, artifactType: "app", status: "building" });
  const a = await s.enqueueJob(jobFor(p.id, "k1"));
  const b = await s.enqueueJob(jobFor(p.id, "k1"));
  assert.equal(a.id, b.id);
  assert.equal((await s.listJobsForProject(p.id)).length, 1);
});

test("claimNextJob serializes one running mutation per project", async () => {
  const s = new InMemoryStore();
  const p = await s.createProject({ ownerId: OWNER, artifactType: "app", status: "building" });
  await s.enqueueJob(jobFor(p.id, "k1"));
  await s.enqueueJob(jobFor(p.id, "k2"));

  const first = await s.claimNextJob("w", 1000);
  assert.ok(first);
  // Same project already has a running job → nothing else claimable.
  assert.equal(await s.claimNextJob("w", 1000), null);

  await s.completeJob(first!.id, { status: "succeeded" });
  const second = await s.claimNextJob("w", 1000);
  assert.ok(second);
  assert.notEqual(second!.id, first!.id);
});

test("claimNextJob allows concurrency across different projects", async () => {
  const s = new InMemoryStore();
  const p1 = await s.createProject({ ownerId: OWNER, artifactType: "app", status: "building" });
  const p2 = await s.createProject({ ownerId: OWNER, artifactType: "slides", status: "building" });
  await s.enqueueJob(jobFor(p1.id, "k1"));
  await s.enqueueJob(jobFor(p2.id, "k2"));
  assert.ok(await s.claimNextJob("w", 1000));
  assert.ok(await s.claimNextJob("w", 1000)); // different project, still claimable
});

test("reconcileStaleRunning moves overdue jobs to unknown", async () => {
  const s = new InMemoryStore();
  const p = await s.createProject({ ownerId: OWNER, artifactType: "app", status: "building" });
  await s.enqueueJob(jobFor(p.id, "k1"));
  const claimed = await s.claimNextJob("w", 1000);
  assert.ok(claimed);

  const future = new Date(Date.now() + 5000);
  const stale = await s.reconcileStaleRunning(future);
  assert.equal(stale.length, 1);
  assert.equal((await s.getJob(claimed!.id))!.status, "unknown");
});

test("setOwnerState persists active project and pending state", async () => {
  const s = new InMemoryStore();
  await s.setOwnerState(OWNER, { activeProjectId: "proj_1", pending: { kind: "none" } });
  const st = await s.getOwnerState(OWNER);
  assert.equal(st.activeProjectId, "proj_1");
  await s.setOwnerState(OWNER, { pending: { kind: "clarify_category", prompt: "x", originMessageId: "m" } });
  assert.equal((await s.getOwnerState(OWNER)).pending.kind, "clarify_category");
  assert.equal((await s.getOwnerState(OWNER)).activeProjectId, "proj_1"); // unchanged
});
