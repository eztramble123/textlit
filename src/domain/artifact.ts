import type { ArtifactType } from "./types.ts";
import { ARTIFACT_TYPES } from "./types.ts";

// Deterministic, offline artifact-type routing. We deliberately avoid an LLM
// call here: routing must be fast, free, and testable, and the spec's mapping is
// rule-shaped. Each rule contributes weight to a category; the winner is chosen
// only when it clearly leads, otherwise we flag the request ambiguous and ask
// one category question.

interface Rule {
  type: ArtifactType;
  // phrases are matched as substrings (already lowercased); weight reflects how
  // strongly the phrase implies the category.
  phrases: Array<[string, number]>;
}

const RULES: Rule[] = [
  {
    // Checked first and weighted high: an explicit phone/iOS request overrides
    // the generic "app" signal ("iphone app" must beat "app").
    type: "mobile_app",
    phrases: [
      ["iphone app", 6],
      ["ios app", 6],
      ["mobile app", 6],
      ["app for my phone", 6],
      ["app for iphone", 6],
      ["phone app", 5],
      ["native app", 4],
      ["app store", 4],
      ["on my iphone", 4],
      ["on my phone", 3],
      ["swift app", 5],
    ],
  },
  {
    type: "game",
    phrases: [
      ["3d game", 6],
      ["video game", 6],
      ["arcade game", 6],
      ["puzzle game", 6],
      ["multiplayer game", 6],
      ["snake game", 6],
      ["platformer", 5],
      ["game", 5],
      ["arcade", 4],
      ["shooter", 4],
      ["rpg", 4],
    ],
  },
  {
    type: "spreadsheet",
    phrases: [
      ["spreadsheet", 6],
      ["google sheets", 5],
      ["google sheet", 5],
      ["excel", 5],
    ],
  },
  {
    type: "document",
    phrases: [
      ["cover letter", 6],
      ["white paper", 6],
      ["resume", 6],
      ["document", 5],
      ["essay", 5],
      ["contract", 5],
      ["ebook", 5],
      ["cv", 4],
      ["newsletter", 4],
      ["proposal", 4],
      ["report", 3],
    ],
  },
  {
    type: "dataviz",
    phrases: [
      ["data visualization", 6],
      ["data viz", 6],
      ["bar chart", 6],
      ["pie chart", 6],
      ["line chart", 6],
      ["line graph", 6],
      ["scatter plot", 6],
      ["infographic", 6],
      ["heatmap", 5],
      ["chart", 3],
      ["visualize", 3],
    ],
  },
  {
    type: "design",
    phrases: [
      ["graphic design", 6],
      ["business card", 6],
      ["brand identity", 6],
      ["social media graphic", 6],
      ["logo", 6],
      ["mockup", 5],
      ["wireframe", 5],
      ["poster", 5],
      ["flyer", 5],
      ["banner", 4],
      ["illustration", 4],
    ],
  },
  {
    type: "slides",
    phrases: [
      ["pitch deck", 5],
      ["slide deck", 5],
      ["slideshow", 5],
      ["presentation", 4],
      ["slides", 4],
      ["slide", 3],
      ["deck", 3],
      ["keynote", 4],
      ["powerpoint", 4],
      ["lesson", 4],
      ["lecture", 4],
      ["teach", 3],
      ["course", 3],
      ["seminar", 3],
      ["workshop", 3],
      ["training", 2],
    ],
  },
  {
    type: "animation",
    phrases: [
      ["animated explainer", 6],
      ["animated story", 6],
      ["animation", 5],
      ["animated", 5],
      ["animate", 4],
      ["explainer", 4],
      ["motion graphic", 5],
      ["cartoon", 4],
      ["storyboard", 3],
      ["moving graphic", 4],
    ],
  },
  {
    type: "app",
    phrases: [
      ["web app", 5],
      ["website", 5],
      ["webapp", 5],
      ["landing page", 5],
      ["web page", 4],
      ["calculator", 5],
      ["dashboard", 4],
      ["to-do list", 4],
      ["todo list", 4],
      ["to do list", 4],
      ["tracker", 4],
      ["portfolio", 4],
      ["chatbot", 4],
      ["quiz", 3],
      ["tool", 3],
      ["widget", 3],
      ["blog", 3],
      ["store", 3],
      ["shop", 3],
      ["form", 2],
      ["site", 3],
      ["app", 2],
    ],
  },
];

export interface Classification {
  type: ArtifactType | null;
  confidence: number; // 0..1
  ambiguous: boolean;
  scores: Record<ArtifactType, number>;
}

// A win must lead the runner-up by at least this margin; otherwise the request
// is genuinely cross-category (e.g. "animated presentation") and we ask.
const MARGIN = 2;

export const classifyArtifact = (rawText: string): Classification => {
  const scores = Object.fromEntries(ARTIFACT_TYPES.map((t) => [t, 0])) as Record<
    ArtifactType,
    number
  >;

  // Score against a working copy of the text, "consuming" each matched span so
  // shorter overlapping phrases can't double-count it (e.g. "animated" must not
  // also score "animate") and a higher-priority category's phrase removes the
  // word from a lower-priority one ("iphone app" consumes the bare "app"). Rules
  // are processed in priority order (mobile_app → slides → animation → app), and
  // phrases longest-first within each rule.
  let work = ` ${rawText.toLowerCase()} `;
  for (const rule of RULES) {
    const phrases = [...rule.phrases].sort((a, b) => b[0].length - a[0].length);
    for (const [phrase, weight] of phrases) {
      let idx = work.indexOf(phrase);
      while (idx !== -1) {
        scores[rule.type] += weight;
        work = work.slice(0, idx) + " ".repeat(phrase.length) + work.slice(idx + phrase.length);
        idx = work.indexOf(phrase);
      }
    }
  }

  const ranked = [...ARTIFACT_TYPES].sort((a, b) => scores[b] - scores[a]);
  const top = ranked[0]!;
  const second = ranked[1]!;
  const topScore = scores[top];
  const secondScore = scores[second];

  if (topScore === 0) {
    return { type: null, confidence: 0, ambiguous: true, scores };
  }
  const ambiguous = topScore - secondScore < MARGIN;
  const total = Object.values(scores).reduce((a, b) => a + b, 0);
  const confidence = total > 0 ? topScore / total : 0;
  return { type: ambiguous ? null : top, confidence, ambiguous, scores };
};

// Map a free-text answer to the category question onto a concrete type. Accepts
// category words, synonyms, and 1-4 numeric choices (matching the order shown to
// the user). Returns null when the answer is unrecognizable.
export const parseCategoryAnswer = (rawText: string): ArtifactType | null => {
  const t = rawText.trim().toLowerCase();
  // Specific types first; the generic "app" check is last so "game"/"chart"/etc.
  // win over the bare "app" fallback.
  if (/^\s*1\b/.test(t) || /slide|present|deck|lesson|lecture|keynote|powerpoint/.test(t)) return "slides";
  if (/^\s*2\b/.test(t) || /animat|explainer|cartoon|motion/.test(t)) return "animation";
  if (/^\s*4\b/.test(t) || /mobile|iphone|ios/.test(t)) return "mobile_app";
  if (/game|arcade|platformer/.test(t)) return "game";
  if (/spreadsheet|excel|google sheet/.test(t)) return "spreadsheet";
  if (/document|resume|essay|report|letter|\bdoc\b|\bpdf\b/.test(t)) return "document";
  if (/chart|graph|visualiz|data ?viz|infographic/.test(t)) return "dataviz";
  if (/design|logo|poster|flyer|mockup|wireframe|banner/.test(t)) return "design";
  if (/^\s*3\b/.test(t) || /app|web|site|tool|calculator|dashboard/.test(t)) return "app";
  return null;
};
