import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyArtifact, parseCategoryAnswer } from "../src/domain/artifact.ts";
import { parseAffirmation, parseCommand } from "../src/domain/commands.ts";
import { detectConfirmation } from "../src/domain/confirmation.ts";
import { deriveTitle, enrichPrompt } from "../src/domain/prompt.ts";

test("classifyArtifact routes presentations to slides", () => {
  const c = classifyArtifact("Make me a presentation about the solar system");
  assert.equal(c.type, "slides");
  assert.equal(c.ambiguous, false);
});

test("classifyArtifact routes animated explainers to animation", () => {
  const c = classifyArtifact("Create an animated explainer about photosynthesis");
  assert.equal(c.type, "animation");
});

test("classifyArtifact routes websites and tools to app", () => {
  for (const p of ["Build a tip calculator website", "a to-do list tool"]) {
    assert.equal(classifyArtifact(p).type, "app", p);
  }
});

test("classifyArtifact routes the expanded creation types", () => {
  assert.equal(classifyArtifact("make me a 3D game").type, "game");
  assert.equal(classifyArtifact("make a snake game").type, "game");
  assert.equal(classifyArtifact("build me a budget spreadsheet").type, "spreadsheet");
  assert.equal(classifyArtifact("write me a resume").type, "document");
  assert.equal(classifyArtifact("create a bar chart of sales data").type, "dataviz");
  assert.equal(classifyArtifact("design a logo for my brand").type, "design");
});

test("classifyArtifact routes explicit iPhone requests to mobile_app", () => {
  const c = classifyArtifact("Build an iPhone app to track my water intake");
  assert.equal(c.type, "mobile_app");
});

test("'iphone app' beats the generic 'app' signal", () => {
  const c = classifyArtifact("an iphone app");
  assert.equal(c.type, "mobile_app");
});

test("classifyArtifact flags genuinely ambiguous requests", () => {
  const c = classifyArtifact("make me something about dogs");
  assert.equal(c.ambiguous, true);
  assert.equal(c.type, null);
});

test("cross-category requests are ambiguous (animated presentation)", () => {
  const c = classifyArtifact("an animated presentation");
  assert.equal(c.ambiguous, true);
});

test("parseCategoryAnswer maps words and numbers", () => {
  assert.equal(parseCategoryAnswer("slides"), "slides");
  assert.equal(parseCategoryAnswer("animation"), "animation");
  assert.equal(parseCategoryAnswer("app"), "app");
  assert.equal(parseCategoryAnswer("mobile app"), "mobile_app");
  assert.equal(parseCategoryAnswer("4"), "mobile_app");
  assert.equal(parseCategoryAnswer("1"), "slides");
  assert.equal(parseCategoryAnswer("???"), null);
});

test("parseCommand recognizes only whole-message control words", () => {
  assert.deepEqual(parseCommand("STATUS"), { kind: "status" });
  assert.deepEqual(parseCommand("projects"), { kind: "projects" });
  assert.deepEqual(parseCommand("new"), { kind: "new" });
  assert.deepEqual(parseCommand("USE 2"), { kind: "use", ref: "2" });
  assert.deepEqual(parseCommand("hello"), { kind: "greeting" });
  assert.deepEqual(parseCommand("Hey Textlit!"), { kind: "greeting" });
  assert.deepEqual(parseCommand("help"), { kind: "help" });
  assert.deepEqual(parseCommand("What can you do?"), { kind: "help" });
  assert.deepEqual(parseCommand("How do I use this?"), { kind: "help" });
  assert.deepEqual(parseCommand("Is it ready?"), { kind: "status" });
  assert.deepEqual(parseCommand("Send me the link"), { kind: "status" });
  assert.deepEqual(parseCommand("Show projects"), { kind: "projects" });
  assert.deepEqual(parseCommand("Fresh start"), { kind: "new" });
  assert.deepEqual(parseCommand("Cancel"), { kind: "cancel" });
});

test("parseCommand does NOT hijack creation prompts", () => {
  assert.equal(parseCommand("Status dashboard for my startup"), null);
  assert.equal(parseCommand("Use AI to summarize my notes"), null);
  assert.equal(parseCommand("New years resolution tracker app"), null);
  assert.equal(parseCommand("hello build me a website"), null);
});

test("parseAffirmation understands yes/no", () => {
  for (const y of ["yes", "Y", "yeah", "confirm", "go ahead", "do it"]) {
    assert.equal(parseAffirmation(y), "yes", y);
  }
  for (const n of ["no", "nope", "cancel", "stop"]) {
    assert.equal(parseAffirmation(n), "no", n);
  }
  assert.equal(parseAffirmation("maybe later about the weather"), null);
});

test("detectConfirmation fires only for scoped sensitive actions", () => {
  assert.equal(detectConfirmation("publish my site to a custom domain").required, true);
  assert.equal(detectConfirmation("add Stripe checkout").category, "payments");
  assert.equal(detectConfirmation("store my OpenAI api key").category, "secrets");
  assert.equal(detectConfirmation("delete everything and start over").category, "destructive");
  assert.equal(detectConfirmation("connect to my Google Calendar").category, "external_integration");
  assert.equal(detectConfirmation("make a calculator for tips").required, false);
});

test("enrichPrompt embeds the artifact type and user text", () => {
  const enriched = enrichPrompt("slides", "the water cycle");
  assert.match(enriched, /slide deck/i);
  assert.match(enriched, /water cycle/);
});

test("deriveTitle produces a short capitalized label", () => {
  assert.equal(deriveTitle("a tip calculator for restaurants"), "A tip calculator for restaurants");
  assert.match(deriveTitle("build me a very long detailed presentation about marine biology ok"), /…$/);
});
