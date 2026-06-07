import { ARTIFACT_LABELS } from "./types.ts";
import type { ArtifactType } from "./types.ts";
import type { Job, Project } from "../store/types.ts";

// All user-facing copy lives here so the voice stays consistent and tests can
// assert on it. Tone: consumer-friendly, no coding jargon (per positioning —
// users don't need to know this touches Replit).

const label = (t: ArtifactType): string => ARTIFACT_LABELS[t];

export const msg = {
  ackCreate: (t: ArtifactType): string =>
    `On it — building your ${label(t)} now. I'll text you the moment it's ready. ✨`,

  ackRevise: (t: ArtifactType): string =>
    `Got it — updating your ${label(t)}. One sec…`,

  progress: (t: ArtifactType): string =>
    `Still working on your ${label(t)} — almost there. 🛠️`,

  // Sent once the Agent has accepted the build and returned a live link. The
  // link updates in real time as the Agent works.
  buildStarted: (t: ArtifactType, url: string): string =>
    url
      ? `🛠️ Here's your live link — it builds in real time, so refresh to watch your ${label(t)} come together:\n${url}`
      : `🛠️ Building your ${label(t)} now — I'll send the link the moment it's ready.`,

  reviseStarted: (t: ArtifactType, url: string): string =>
    url
      ? `🛠️ Updating your ${label(t)} live — follow along here:\n${url}`
      : `🛠️ Updating your ${label(t)} now…`,

  // A single "still working" update while the Agent builds. Kept to one message
  // on purpose: Sendblue's free shared plan rate-limits, so a 5-6 message stream
  // per build backs up and arrives late/out of order. One nudge + the link + a
  // "ready" message is enough without flooding the line.
  buildProgress: (t: ArtifactType): string[] => [
    `⏳ Still working on your ${label(t)} — generating and styling it…`,
  ],

  buildLikelyReady: (t: ArtifactType, url: string): string =>
    url
      ? `✅ Your ${label(t)} should be ready now — take a look:\n${url}\n\nWant changes? Just text me what to tweak.`
      : `✅ Your ${label(t)} should be ready now! Text me any changes you'd like.`,

  categoryQuestion: (): string =>
    `Quick question so I build the right thing — what kind of thing is it?\n` +
    `e.g. website, app, game, presentation, animation, document, spreadsheet, chart, or design.`,

  confirmQuestion: (reason: string): string =>
    `${reason}. Want me to go ahead?\nReply YES to proceed or NO to cancel.`,

  confirmCancelled: (): string => `No problem — I won't do that. Anything else you'd like to build?`,

  greeting: (): string =>
    `Hey — I'm here. Text me what you'd like to build, or send HELP to see what I can do.`,

  cancelReceived: (): string =>
    `Cancelled. I won't start anything new from that request. ` +
    `If a build is already running in Replit, it may still finish there. Text STATUS to check.`,

  completion: (project: Project): string => {
    const summary = project.lastSummary?.trim() || `Your ${label(project.artifactType)} is ready.`;
    const link = project.shareUrl ? `\n\n${project.shareUrl}` : "";
    return `✨ Your ${label(project.artifactType)} is ready!\n\n${summary}${link}`;
  },

  unknownOutcome: (t: ArtifactType): string =>
    `I sent your ${label(t)} to the builder but didn't get a clear confirmation it finished. ` +
    `To avoid creating a duplicate, I won't retry on my own. ` +
    `Text STATUS to check, or say "try again" if you'd like me to.`,

  failure: (t: ArtifactType): string =>
    `Hmm — I couldn't finish your ${label(t)} this time. ` +
    `Reply "try again" and I'll give it another go.`,

  noActiveProject: (): string =>
    `You don't have an active creation yet. Just text me what you'd like to build!`,

  projectsList: (projects: Project[]): string => {
    if (projects.length === 0) return `You don't have any creations yet. Text me an idea to start!`;
    const lines = projects
      .slice(0, 10)
      .map((p, i) => {
        const title = p.title?.trim() || `${label(p.artifactType)}`;
        return `${i + 1}. ${title} — ${label(p.artifactType)} (${p.status})`;
      })
      .join("\n");
    return `Your creations:\n${lines}\n\nReply "USE 1" (etc.) to switch.`;
  },

  statusReport: (project: Project, latest: Job | null): string => {
    const head = `${project.title?.trim() || label(project.artifactType)} (${label(project.artifactType)}) — ${project.status}`;
    const jobLine = latest ? `\nLatest action: ${latest.type} (${latest.status})` : "";
    const link = project.shareUrl ? `\n${project.shareUrl}` : "";
    return `${head}${jobLine}${link}`;
  },

  useSwitched: (project: Project): string =>
    `Switched to "${project.title?.trim() || label(project.artifactType)}". ` +
    `Send a message to revise it, or NEW to start something else.`,

  useNotFound: (ref: string): string =>
    `I couldn't find a creation matching "${ref}". Reply PROJECTS to see the list.`,

  newStarted: (): string => `Fresh start! What would you like me to build?`,

  help: (): string =>
    `I turn your ideas into presentations, animations, websites, apps, games, documents, spreadsheets, charts, and designs — just text me what you want.\n\n` +
    `Optional controls:\n` +
    `• NEW — start a new creation\n` +
    `• PROJECTS — list your creations\n` +
    `• USE <number> — switch active creation\n` +
    `• STATUS — check the current one`,

  smsFallbackNotice: (): string =>
    `Heads up — your last message came through as SMS (green bubble). ` +
    `I'll keep working; some previews may not attach over SMS.`,
};
