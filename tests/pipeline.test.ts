import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OWNER,
  buildFakeHarness,
  normalizedInbound,
  rawRequest,
  type FakeHarness,
} from "./helpers.ts";

const post = (h: FakeHarness, text: string, overrides: Record<string, unknown> = {}) =>
  h.service.handleReceive(rawRequest(normalizedInbound({ text, ...overrides })));

test("unauthorized phone numbers are rejected (no project, no reply)", async () => {
  const h = buildFakeHarness();
  const res = await post(h, "build a game", { senderId: "+19998887777" });
  assert.equal(res.body.status, "rejected");
  assert.equal(h.provider.sent.length, 0);
  assert.equal((await h.store.listProjects("+19998887777")).length, 0);
  assert.equal((await h.store.listProjects(OWNER)).length, 0);
});

test("duplicate webhooks trigger only one creation", async () => {
  const h = buildFakeHarness();
  const first = await post(h, "Build a tip calculator website", { providerMessageId: "dup-1" });
  const second = await post(h, "Build a tip calculator website", { providerMessageId: "dup-1" });
  assert.equal(first.body.action, "create");
  assert.equal(second.body.status, "duplicate");
  assert.equal((await h.store.listProjects(OWNER)).length, 1);
  // Exactly one acknowledgement.
  assert.equal(h.provider.texts().filter((t) => /building your/i.test(t)).length, 1);
});

test("ambiguous requests receive a category question and create nothing yet", async () => {
  const h = buildFakeHarness();
  await post(h, "make me something cool about dogs");
  assert.match(h.provider.lastText()!, /slides, animation, app, or mobile app/i);
  assert.equal((await h.store.listProjects(OWNER)).length, 0);
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "clarify_category");
});

test("answering the category question creates the chosen type", async () => {
  const h = buildFakeHarness();
  await post(h, "something about the water cycle"); // ambiguous
  await post(h, "slides");
  const projects = await h.store.listProjects(OWNER);
  assert.equal(projects.length, 1);
  assert.equal(projects[0]!.artifactType, "slides");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "none");
});

test("natural-language requests route to slides, animation, and app", async () => {
  const cases: Array<[string, string]> = [
    ["Make a presentation about the solar system", "slides"],
    ["Create an animated explainer about photosynthesis", "animation"],
    ["Build a tip calculator website", "app"],
  ];
  for (const [text, type] of cases) {
    const h = buildFakeHarness();
    await post(h, text);
    const projects = await h.store.listProjects(OWNER);
    assert.equal(projects.length, 1, text);
    assert.equal(projects[0]!.artifactType, type, text);
  }
});

test("follow-up messages revise the active project without changing its type", async () => {
  const h = buildFakeHarness();
  await post(h, "Build a tip calculator website"); // app
  const [project] = await h.store.listProjects(OWNER);
  await post(h, "make the buttons blue and add a dark mode");

  const jobs = await h.store.listJobsForProject(project!.id);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0]!.type, "create");
  assert.equal(jobs[1]!.type, "revise");
  assert.equal(jobs[1]!.artifactType, "app"); // unchanged type
  assert.match(h.provider.lastText()!, /updating your app/i);
});

test("capability questions answer help instead of revising the active project", async () => {
  const h = buildFakeHarness();
  await post(h, "Make a presentation about whales");
  const [project] = await h.store.listProjects(OWNER);

  const res = await post(h, "What can you do?");

  assert.equal(res.body.action, "help");
  const jobs = await h.store.listJobsForProject(project!.id);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.type, "create");
  assert.match(h.provider.lastText()!, /presentations, animations, websites, and apps/i);
});

test("greetings answer immediately instead of revising the active project", async () => {
  const h = buildFakeHarness();
  await post(h, "Make a presentation about whales");
  const [project] = await h.store.listProjects(OWNER);

  const res = await post(h, "hello");

  assert.equal(res.body.action, "greeting");
  const jobs = await h.store.listJobsForProject(project!.id);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.type, "create");
  assert.match(h.provider.lastText()!, /i'm here/i);
});

test("common control and meta messages stay off the slow Replit revision path", async () => {
  const cases: Array<[string, string]> = [
    ["hello", "greeting"],
    ["hey there", "greeting"],
    ["help me", "help"],
    ["what is the status?", "status"],
    ["is it ready?", "status"],
    ["how is it going?", "status"],
    ["send me the link", "status"],
    ["show preview", "status"],
    ["show projects", "projects"],
    ["list projects", "projects"],
    ["show my creations", "projects"],
    ["fresh start", "new"],
    ["cancel", "cancel"],
    ["stop", "cancel"],
  ];

  for (const [text, action] of cases) {
    const h = buildFakeHarness();
    await post(h, "Make a presentation about whales");
    const [project] = await h.store.listProjects(OWNER);

    const res = await post(h, text);

    assert.equal(res.body.action, action, text);
    const jobs = await h.store.listJobsForProject(project!.id);
    assert.equal(jobs.length, 1, text);
    assert.equal(jobs[0]!.type, "create", text);
  }
});

test("scoped confirmation is required for payments, then proceeds on YES", async () => {
  const h = buildFakeHarness();
  await post(h, "build a website that takes Stripe payments");
  assert.match(h.provider.lastText()!, /payments/i);
  assert.match(h.provider.lastText()!, /reply yes/i);
  assert.equal((await h.store.listProjects(OWNER)).length, 0); // nothing built yet

  await post(h, "yes");
  const projects = await h.store.listProjects(OWNER);
  assert.equal(projects.length, 1);
  assert.equal((await h.store.listJobsForProject(projects[0]!.id)).length, 1);
});

test("confirmation can be declined and nothing is built", async () => {
  const h = buildFakeHarness();
  await post(h, "publish my app to a custom domain");
  await post(h, "no");
  assert.match(h.provider.lastText()!, /won't do that/i);
  assert.equal((await h.store.listProjects(OWNER)).length, 0);
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "none");
});

test("cancel clears pending clarification without creating a project", async () => {
  const h = buildFakeHarness();
  await post(h, "make me something about dogs");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "clarify_category");

  const res = await post(h, "cancel");

  assert.equal(res.body.action, "cancel");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "none");
  assert.equal((await h.store.listProjects(OWNER)).length, 0);
});

test("help and greetings escape pending clarification without creating a project", async () => {
  const h = buildFakeHarness();
  await post(h, "make me something about dogs");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "clarify_category");

  const hello = await post(h, "hello");

  assert.equal(hello.body.action, "greeting");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "none");
  assert.equal((await h.store.listProjects(OWNER)).length, 0);

  await post(h, "make me something about cats");
  const help = await post(h, "help");

  assert.equal(help.body.action, "help");
  assert.equal((await h.store.getOwnerState(OWNER)).pending.kind, "none");
  assert.equal((await h.store.listProjects(OWNER)).length, 0);
});

test("NEW clears the active creation so the next message starts fresh", async () => {
  const h = buildFakeHarness();
  await post(h, "Build a tip calculator website");
  await post(h, "new");
  assert.equal((await h.store.getOwnerState(OWNER)).activeProjectId, null);
  await post(h, "Make a presentation about whales");
  const projects = await h.store.listProjects(OWNER);
  assert.equal(projects.length, 2); // a new project, not a revision
  assert.equal(projects[0]!.artifactType, "slides");
});

test("PROJECTS / USE / STATUS controls", async () => {
  const h = buildFakeHarness();
  await post(h, "Build a tip calculator website");
  await post(h, "new");
  await post(h, "Make a presentation about whales");

  await post(h, "projects");
  assert.match(h.provider.lastText()!, /Your creations:/);

  await post(h, "USE 2"); // switch to the older (calculator) project
  assert.match(h.provider.lastText()!, /Switched to/);

  await post(h, "status");
  assert.match(h.provider.lastText()!, /app/i);
});
