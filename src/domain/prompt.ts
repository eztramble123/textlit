import type { ArtifactType } from "./types.ts";

// Enriches the user's natural-language request with the selected artifact type
// before it is handed to Replit. This is where "make me something about dogs"
// becomes a precise instruction to build slides vs. an animation vs. an app.
const PREFACE: Record<ArtifactType, string> = {
  slides:
    "Create a polished, presentation-ready slide deck. Use clear titles, concise bullet points, and a consistent visual theme. Make it viewable in the browser.",
  animation:
    "Create an animated explainer/animation that plays in the browser. Use smooth motion and clear visual storytelling.",
  app:
    "Build a working web app that runs in the browser. Make it functional, responsive, and visually clean.",
  mobile_app:
    "Build a mobile-first app experience optimized for iPhone screen sizes, with touch-friendly controls and a native-feeling layout.",
  game:
    "Build a playable game that runs in the browser, with clear controls, a scoring/win condition, and smooth, responsive gameplay.",
  document:
    "Create a clean, well-structured document with clear headings and formatting, viewable in the browser.",
  spreadsheet:
    "Create a functional spreadsheet with sensible columns, formulas where helpful, and editable cells, viewable in the browser.",
  dataviz:
    "Create an interactive data visualization (charts/graphs) that is clear, labeled, and explorable in the browser.",
  design:
    "Create a polished visual design (e.g. logo, poster, or graphic) with strong layout, color, and typography, viewable in the browser.",
};

export const enrichPrompt = (artifactType: ArtifactType, prompt: string): string =>
  `${PREFACE[artifactType]}\n\nUser request: ${prompt.trim()}`;

// A short, human title derived from the request, used to label projects in
// PROJECTS/STATUS listings.
export const deriveTitle = (prompt: string): string => {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  const words = cleaned.split(" ").slice(0, 7).join(" ");
  const title = words.length < cleaned.length ? `${words}…` : words;
  return title.charAt(0).toUpperCase() + title.slice(1);
};
