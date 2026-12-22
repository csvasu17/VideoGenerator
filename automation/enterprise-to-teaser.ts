#!/usr/bin/env node
/**
 * enterprise-to-teaser.ts — Re-purposes an already-built root-level Enterprise
 * package (out/<slug>/demo-package.json, meta.templateId === 'enterprise',
 * produced by the automated `pipeline:enterprise` / record-app-clips.ts run)
 * into a short (~35-45s) TeaserVideo-shaped cut: cold-open B-roll hook →
 * breathing B-roll beat → 3 short real-footage feature glimpses (last held
 * longest as the "hero" payoff) → mid-teaser B-roll benefit card → outro.
 *
 * Sibling of manual-recording-to-teaser.ts, which does the exact same job
 * one level ABOVE the "Manual Recording → Enterprise" bridge package
 * (out/<slug>/manual-recording/demo-package.json, one shared cropped video
 * file). This script targets the OTHER Enterprise output shape instead: the
 * root-level package the fully-automated Playwright pipeline itself produces,
 * where each scene's recordingPath points at one of several per-role flow
 * recordings (recordings/flow-admin.mp4, flow-l1.mp4, ...), not one shared file.
 * Reuses all of Enterprise's already-curated real scenes, on-theme B-roll,
 * benefit bullets and presenter tagline as-is — zero new Playwright recording,
 * zero new stock-footage fetching.
 *
 * Prerequisite: the Enterprise pipeline has already run for this product
 * (out/<slug>/demo-package.json with meta.templateId === 'enterprise' exists).
 *
 * Usage:
 *   npx ts-node --project tsconfig.scripts.json automation/enterprise-to-teaser.ts [options]
 *
 * Options:
 *   --build-only     Write teaser/demo-package.json + teaser/voice-script.json
 *                     and synthesize narration, but skip the final render —
 *                     preview via "EnterpriseTeaserVideo" in Remotion Studio
 *                     and render from there instead.
 *   --render-only    Skip AI copy/scene-selection entirely and render the
 *                     teaser/demo-package.json already on disk exactly as it
 *                     is (use after reviewing/approving a --build-only run).
 *
 * Output:
 *   out/<slug>/teaser/demo-package.json   — TeaserVideo package
 *   out/<slug>/teaser/voice-script.json   — matching voice script
 *   out/<slug>/teaser/voice-segments/     — narration MP3s
 *   out/<slug>/teaser/music/background.mp3 — background music (best-effort)
 *   out/<slug>/teaser/recordings/         — hardlinked subset of real clips actually used
 *   out/<slug>/teaser/teaser-video.mp4    — final rendered video (unless --build-only)
 *
 * Preview: open "EnterpriseTeaserVideo" in Remotion Studio.
 */

import * as fs        from 'fs';
import * as path      from 'path';
import * as dotenv    from 'dotenv';
import { execSync }   from 'child_process';
import { AzureOpenAI } from 'openai';
import { OUT_DIR, ROOT, APP_SLUG } from './config';
import { fetchBackgroundMusic } from './fetch-background-music';

dotenv.config({ path: path.resolve(__dirname, '../.env'), override: true });

// ─── Config ─────────────────────────────────────────────────────────────────

const FPS = 30;
const BROLL_HOOK_SEC    = 4;
const BROLL_PLAIN_SEC   = 4;
const BROLL_BENEFIT_SEC = 4;
const FEATURE_SEC       = 9;   // regular feature glimpse (initial estimate; stretched to narration, capped by real footage available)
const HERO_FEATURE_SEC  = 14;  // last feature clip — held longest as the payoff
const OUTRO_SEC         = 4;
// Matches generate-voice.ts's syncTeaserTimings() TEASER_BUFFER_SEC — kept in
// sync deliberately since this script reimplements that same stretch-by-
// actual-audio logic locally (can't call the real one without touching
// whatever demo-package.json the live .env's OUT_DIR happens to resolve to —
// see the --no-sync note on synthesizeNarration() below).
const TEASER_BUFFER_SEC = 0.8;
const MIN_FEATURE_SEC   = 4;

const MUSIC_VOLUME   = parseFloat(process.env['BACKGROUND_MUSIC_VOLUME']       ?? '0.08');
const MUSIC_FADE_SEC = parseFloat(process.env['BACKGROUND_MUSIC_FADE_OUT_SEC'] ?? '3');

const ENT_PKG_PATH   = path.join(OUT_DIR, 'demo-package.json');
const TEASER_DIR      = path.join(OUT_DIR, 'teaser');
const TEASER_PKG_PATH          = path.join(TEASER_DIR, 'demo-package.json');
const TEASER_VOICE_SCRIPT_PATH = path.join(TEASER_DIR, 'voice-script.json');
// generate-voice.ts always resolves a voice-script's `voiceDir` relative to
// OUT_DIR (never relative to the --script file's own directory), so this MUST
// carry the 'teaser/' prefix — a bare 'voice-segments' would collide with the
// ROOT Enterprise pipeline's own out/<slug>/voice-segments/ folder (confirmed
// live: an earlier version of this script without the prefix wrote 8 stray
// files straight into it). Same OUT_DIR-relative convention Studio playback
// (the "EnterpriseTeaserVideo" composition, public-dir === OUT_DIR) expects.
const TEASER_VOICE_DIR_NAME    = 'teaser/voice-segments';
const TEASER_VOICE_DIR         = path.join(OUT_DIR, TEASER_VOICE_DIR_NAME);
const TEASER_TMP_SCRIPT_PATH   = path.join(TEASER_VOICE_DIR, '_synthetic-voice-script.json');
const TEASER_OUTPUT_VIDEO      = path.join(TEASER_DIR, 'teaser-video.mp4');
// Same OUT_DIR-relative reasoning as TEASER_VOICE_DIR_NAME above.
const MUSIC_REL_PATH            = 'teaser/music/background.mp3';

const RENDER_ONLY = process.argv.includes('--render-only');
const BUILD_ONLY  = process.argv.includes('--build-only');

// ── Per-slug hero-scene overrides ───────────────────────────────────────────
// The default pickHeroScenes() heuristic (dedupe by title, pick early/mid/late
// across the deduped list) is a reasonable product-agnostic default, but a
// human glance at the real narration usually finds a stronger trio — same
// override-table convention manual-recording-to-teaser.ts uses.
const TEASER_HERO_OVERRIDES: Record<string, string[]> = {
  // Chosen by reading the real per-scene narration in out/ticketflow/demo-package.json:
  // scene-1 opens on the AI-powered admin command center ("AI Performance
  // Ecosystem") — a strong hook-continuation; scene-8 is the L1 agent's "AI
  // Issue Insights" — AI-driven diagnostics, engaging mid-arc payoff; scene-16
  // is Support's "Guided Ticket Creation" — a step-by-step wizard, held as the
  // hero (also the LAST scene recorded in flow-support.mp4, giving it the most
  // real trailing footage of any candidate: ~13.7s before the file ends).
  // Spans admin → L1 agent → support roles, echoing the benefit slide's
  // "Multi-Role Access" bullet.
  'ticketflow': ['scene-1', 'scene-8', 'scene-16'],
  // PayerCore has no shared per-role flow file — every scene is its own
  // standalone recording (recordings/dashboard.mp4, auth-queue.mp4, ...),
  // each with 20s+ of unused trailing footage, so duration-capping is a
  // non-issue here. Picked to span the PA lifecycle across roles and echo
  // 3 of benefitSlide's 5 bullets: scene-2 (Alice/Intake, "Hub Documentation
  // Mission") — AI Clinical Extraction; scene-6 (Nancy/UM, "File d'attente
  // d'autorisation") — Readiness Score Engine reducing TAT; scene-13
  // (Sam/oversight, "Agent Audit Trail") — held as hero, Full Audit
  // Transparency. scene-1 (login) has no recordingPath, excluded.
  'payercore': ['scene-2', 'scene-6', 'scene-13'],
  // Like PayerCore, every scene is its own standalone recording (20s+ headroom
  // each). Picked to arc from visibility to intelligence to confidence: scene-2
  // ("Fleet Command Center") opens on live fleet-wide status; scene-6 ("AI
  // Predictive Maintenance") is the flagship differentiator, echoing the
  // benefit slide's #1 bullet; scene-7 ("Digital Twin Simulator") is held as
  // hero — the most visually distinctive capability (fault injection on a
  // digital twin), closing on risk-free validation/confidence.
  'fleet360': ['scene-2', 'scene-6', 'scene-7'],
};

// ─── ffmpeg / ffprobe (Remotion's bundled copies) ──────────────────────────

function findBin(name: 'ffmpeg' | 'ffprobe'): string {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-win32-x64-msvc', exe),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-darwin-arm64',   exe),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-darwin-x64',     exe),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-linux-x64-gnu',  exe),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-linux-arm64-gnu', exe),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(`Could not find Remotion bundled ${name}. Run \`npm install\` then try again.`);
}

function getMediaDurationSec(filePath: string): number {
  if (!fs.existsSync(filePath)) return 0;
  const out = execSync(`"${findBin('ffprobe')}" -v quiet -show_entries format=duration -of csv=p=0 "${filePath}"`, { encoding: 'utf-8' });
  const dur = parseFloat(out.trim());
  return isNaN(dur) ? 0 : dur;
}

function stripMarkdown(text: string): string {
  return text.replace(/\*\*/g, '').replace(/^[-*]\s+/, '').trim();
}

async function retryWithBackoff<T>(fn: () => Promise<T>, maxRetries = 4): Promise<T> {
  let delay = 2000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      if (attempt === maxRetries) throw err;
      const is429 = err?.status === 429 || String(err?.message).includes('429');
      if (!is429) throw err;
      const retryAfter = Number(err?.headers?.['retry-after'] ?? 0) * 1000;
      await new Promise(r => setTimeout(r, retryAfter > 0 ? retryAfter : delay));
      delay *= 2;
    }
  }
  throw new Error('retryWithBackoff: unreachable');
}

// ─── Types read from the already-built root-level Enterprise package ──────

interface EntScene {
  id: string;
  pageId: string;
  title: string;
  narration: string;
  screenshotPath: string;
  recordingPath: string;
  recordingStartSec: number;
}
interface EntBrollScene { id: string; videoPath?: string; subtitle: string }
interface EntBenefitBullet { icon: string; label: string; description: string }
interface EnterprisePackage {
  meta: { productName: string; templateId?: string };
  scenes: EntScene[];
  brollScenes: EntBrollScene[];
  benefitSlide: { bullets: EntBenefitBullet[] };
  presenterClose: { tagline: string };
}

function loadEnterprisePackage(): EnterprisePackage {
  if (!fs.existsSync(ENT_PKG_PATH)) {
    console.error(`  ✗  ${path.relative(ROOT, ENT_PKG_PATH)} not found.`);
    console.error('     Run the Enterprise pipeline first: npm run pipeline:enterprise');
    process.exit(1);
  }
  const pkg: EnterprisePackage = JSON.parse(fs.readFileSync(ENT_PKG_PATH, 'utf-8'));
  if (pkg.meta?.templateId && pkg.meta.templateId !== 'enterprise') {
    console.error(`  ✗  ${path.relative(ROOT, ENT_PKG_PATH)} has meta.templateId="${pkg.meta.templateId}", expected "enterprise".`);
    process.exit(1);
  }
  return pkg;
}

// ─── Hero scene selection ───────────────────────────────────────────────────
//
// Picks 3 short, visually-distinct real-footage moments to stand in for the
// teaser's feature montage. Default heuristic: dedupe consecutive scenes by
// title, then take one from early, middle, and late in the deduped,
// chronological list. TEASER_HERO_OVERRIDES lets a reviewed product override
// this with hand-picked scene ids.

function pickHeroScenes(scenes: EntScene[]): EntScene[] {
  const override = TEASER_HERO_OVERRIDES[APP_SLUG];
  if (override) {
    const byId = new Map(scenes.map(s => [s.id, s]));
    const picked = override.map(id => byId.get(id)).filter((s): s is EntScene => !!s);
    if (picked.length === override.length) return picked;
    console.warn(`  ⚠️  TEASER_HERO_OVERRIDES for "${APP_SLUG}" referenced a scene id not present in the current package — falling back to the automatic picker.`);
  }

  // Some products have a non-footage scene (e.g. a login/brand card with no
  // recordingPath) mixed into the scene list — never eligible as a feature glimpse.
  scenes = scenes.filter(s => !!s.recordingPath);

  const seenTitles = new Set<string>();
  const distinct = scenes.filter(s => {
    if (seenTitles.has(s.title)) return false;
    seenTitles.add(s.title);
    return true;
  });
  if (distinct.length <= 3) return distinct;

  const at = (frac: number) => distinct[Math.min(distinct.length - 1, Math.round(frac * (distinct.length - 1)))];
  const early = distinct[0];
  const mid   = at(0.5);
  const late  = distinct[distinct.length - 1];
  const result = [early, mid, late].filter((s, i, arr) => arr.findIndex(x => x.id === s.id) === i);
  return result.length === 3 ? result : distinct.slice(0, 3);
}

/** How much real footage is available after this scene's recordingStartSec
 *  before the NEXT scene RECORDED IN THE SAME SOURCE FILE begins — used to cap
 *  narration-driven duration stretching so a feature glimpse never bleeds into
 *  a different real scene's footage. Unlike the Manual Recording bridge (one
 *  shared source file for every scene), this package's scenes are split across
 *  several per-role recordingPath files, so the "next scene" must be found
 *  within the SAME file, not just the next scene overall. For the last scene
 *  in a file, falls back to the source file's own remaining runtime (ffprobe),
 *  minus a small safety margin. */
function availableFootageSec(scene: EntScene, allScenes: EntScene[]): number {
  const sameFile = allScenes
    .filter(s => s.recordingPath === scene.recordingPath)
    .sort((a, b) => a.recordingStartSec - b.recordingStartSec);
  const idx = sameFile.findIndex(s => s.id === scene.id);
  const next = sameFile[idx + 1];
  if (next) return Math.max(MIN_FEATURE_SEC, next.recordingStartSec - scene.recordingStartSec);

  const fileDur = getMediaDurationSec(path.join(OUT_DIR, scene.recordingPath));
  if (fileDur > 0) return Math.max(MIN_FEATURE_SEC, fileDur - scene.recordingStartSec - 0.5);
  return HERO_FEATURE_SEC; // ffprobe failed — fall back to the plain estimate, unclamped
}

// ─── AI: short teaser copy + narration, grounded in the picked scenes' real
//     narration plus the Enterprise package's already-approved benefit/tagline ─

interface TeaserBridgeContent {
  hookHeadline:    string;
  benefitHeadline: string;
  benefitWords:    string[];
  featureCaptions: Record<string, string>; // by scene id
  outroTagline:    string;
  narration: {
    hook:    string;
    plain:   string;
    feature: Record<string, string>; // by scene id
    benefit: string;
    outro:   string;
  };
  /** BCP-47-ish code detected from the already-approved reference copy — used
   *  only to pick which fallback text to use and to tag the voice-script for
   *  the (rarely-hit) SAPI fallback voice; the live AI call matches language
   *  by instruction, not by this field. */
  language: string;
}

/** Some products' Enterprise package (benefit bullets, tagline, scene
 *  narration) was generated in a language other than English — the teaser
 *  must match, or it reads as a jarring mix against the product's own
 *  existing marketing video. Heuristic only (accented chars + common
 *  French function words); good enough to steer which static fallback
 *  text is used when there's no AI call to ask directly. */
function detectLanguage(sampleText: string): string {
  const s = sampleText.toLowerCase();
  const accented = (s.match(/[àâçéèêëîïôûùüœ]/g) ?? []).length;
  const frenchWords = (s.match(/\b(vous|votre|pour|avec|dans|les|des|une|réduisez|automatisez|grâce)\b/g) ?? []).length;
  if (accented + frenchWords >= 3) return 'fr';
  return 'en';
}

function fallbackContent(productName: string, picked: EntScene[], tagline: string, language: string): TeaserBridgeContent {
  if (language === 'fr') {
    return {
      hookHeadline:    `${productName}, simplifié`,
      benefitHeadline: 'Conçu pour la clarté',
      benefitWords:    ['PRÉCIS', 'EXPLOITABLE', 'FIABLE'],
      featureCaptions: Object.fromEntries(picked.map(s => [s.id, s.title])),
      outroTagline:    tagline || `Découvrez ${productName} en action`,
      narration: {
        hook:    `Votre équipe perd des heures chaque jour à cause d'outils dispersés et de tâches manuelles.`,
        plain:   `Ce temps s'accumule vite — et c'est du temps que vous ne récupérerez pas.`,
        feature: Object.fromEntries(picked.map(s => [s.id, `${productName} réunit ${s.title.toLowerCase()} dans un seul espace de travail connecté.`])),
        benefit: `Vous perdiez du temps — ce n'est plus le cas.`,
        outro:   tagline || `Découvrez ce que votre équipe regagne avec ${productName}.`,
      },
      language,
    };
  }
  return {
    hookHeadline:    `${productName}, Simplified`,
    benefitHeadline: 'Built for Clarity',
    benefitWords:    ['PRECISE', 'ACTIONABLE', 'RELIABLE'],
    featureCaptions: Object.fromEntries(picked.map(s => [s.id, s.title])),
    outroTagline:    tagline || `See ${productName} in action`,
    narration: {
      hook:    `Your team loses hours every day to scattered tools and manual work.`,
      plain:   `That time adds up fast — and it's time you can't get back.`,
      feature: Object.fromEntries(picked.map(s => [s.id, `${productName} brings ${s.title.toLowerCase()} into one connected workspace.`])),
      benefit: `You were losing time — now you're not.`,
      outro:   tagline || `See what your team gets back with ${productName}.`,
    },
    language,
  };
}

async function generateTeaserBridgeContent(
  productName: string,
  picked:      EntScene[],
  benefitBullets: EntBenefitBullet[],
  tagline:     string,
): Promise<TeaserBridgeContent> {
  const language = detectLanguage([tagline, ...benefitBullets.map(b => `${b.label} ${b.description}`), ...picked.map(s => s.narration)].join(' '));
  const DEFAULT = fallbackContent(productName, picked, tagline, language);
  const apiKey   = process.env['AZURE_OPENAI_API_KEY'];
  const endpoint = process.env['AZURE_OPENAI_ENDPOINT'];
  if (!apiKey || !endpoint) {
    console.warn('  ⚠️  No Azure OpenAI credentials — using generic fallback copy.');
    return DEFAULT;
  }

  const client = new AzureOpenAI({
    apiKey, endpoint,
    deployment: process.env['AZURE_OPENAI_DEPLOYMENT'] ?? 'gpt-4.1',
    apiVersion: process.env['OPENAI_API_VERSION'] ?? '2024-12-01-preview',
  });

  const sceneList = picked.map(s => `[${s.id}] ${s.title}: ${s.narration}`).join('\n\n');
  const benefitText = benefitBullets.map(b => `${b.label} — ${b.description}`).join('\n');

  const prompt = `You are writing the VOICEOVER SCRIPT for a ~35-second product TEASER — one continuous story read aloud by a single narrator, not a list of independent screen descriptions. Every line must connect to the one before it; a viewer should feel a beginning, middle, and end, not a spec sheet.

PRODUCT: ${productName}

REAL SCREENS SHOWN (in order, with their full walkthrough narration for context — your teaser lines must be MUCH shorter than these, just the punchy essence):
${sceneList}

ALREADY-APPROVED PRODUCT BENEFITS (for tone/message consistency with this product's other marketing video):
${benefitText}

ALREADY-APPROVED CLOSING TAGLINE (for tone consistency — you may reuse or closely riff on this):
"${tagline}"

STORY ARC — write the "narration" fields below as ONE connected script following this exact shape:
1. HOOK (spoken over the cold-open B-roll): name the real, specific pain/cost implied by the product context above — concretely, not abstractly ("you" language). This sets up a tension the rest of the script resolves.
2. PLAIN (second B-roll beat): a second sentence still on the problem/stakes side, OR the pivot into the promise — different angle than the hook, same throughline, still second-person.
3. FEATURE lines (one per real screen above, in the SAME order): each one is a STEP in a progression, not a standalone fact — use connective language ("First...", "From there...", "And when it matters most...") so they read as one walkthrough, phrased around the OUTCOME for "you"/"your team", not just what the screen displays.
4. BENEFIT: this line must ECHO the hook's specific language/theme — same idea, resolved ("you were losing X — now you don't"). It is the payoff of the tension set up in step 1, not a fresh unrelated claim.
5. OUTRO: closing line that calls back to the opening tension for a resolved arc (not a generic "request a demo") — end on the transformation, then invite action. May riff on the already-approved tagline above.

Write your ENTIRE response — every field, including the headlines and captions — in the SAME language as the REAL SCREENS / BENEFITS / TAGLINE reference text above. Do not translate to English or any other language; match their language exactly. Address the viewer directly and personally throughout (second person — "you"/"your team", or that language's equivalent), matching the reference's tone and formality — never a flat third-person description ("users", "teams", "the platform lets them..."). Every narration line must sound natural read aloud, not like a bullet point.

Output a JSON object (no markdown fences) with exactly:
{
  "hookHeadline": "bold 3-5 word cold-open on-screen headline — the promise side of the hook's tension",
  "benefitHeadline": "3-5 word mid-video on-screen headline that visibly ECHOES hookHeadline (same theme/wording family, different angle) — this is the callback",
  "benefitWords": ["exactly 3 short uppercase value words tailored to this product"],
  "featureCaptions": { ${picked.map(s => `"${s.id}": "3-5 word on-screen caption naming what this screen does"`).join(', ')} },
  "outroTagline": "short 5-9 word closing on-screen tagline that echoes the resolved tension, not a generic CTA",
  "narration": {
    "hook": "ONE spoken sentence (9-13 words) — the specific pain/tension, second person",
    "plain": "ONE spoken sentence (9-13 words) — continues the problem or pivots to the promise, second person",
    "feature": { ${picked.map(s => `"${s.id}": "ONE spoken sentence (11-16 words), second person, using a connective opener so it reads as the next step in a walkthrough"`).join(', ')} },
    "benefit": "ONE spoken sentence (9-13 words) that explicitly echoes the hook's language/theme — the resolved payoff, second person",
    "outro": "ONE short spoken closing sentence (7-10 words) that calls back to the opening tension before the call to action"
  }
}
Be specific to this product — no generic SaaS boilerplate. Keep every narration line tight and short enough to read aloud comfortably over a 9-14 second clip. Plain text only in every field — no markdown, no asterisks, no bullet characters.`;

  try {
    const response = await retryWithBackoff(() => client.chat.completions.create({
      model:                  process.env['AZURE_OPENAI_DEPLOYMENT'] ?? 'gpt-4.1',
      max_completion_tokens:  3000,
      reasoning_effort:       'low',
      messages: [{ role: 'user', content: prompt }],
    }));
    const choice = response.choices[0];
    const raw = (choice?.message?.content ?? '').trim();
    if (!raw) {
      console.warn(`  ⚠️  Teaser copy generation returned empty content (finish_reason: ${choice?.finish_reason}) — using fallback copy.`);
      return DEFAULT;
    }
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '');
    const p = JSON.parse(cleaned);
    const n = p.narration ?? {};
    return {
      hookHeadline:    stripMarkdown(p.hookHeadline    || DEFAULT.hookHeadline),
      benefitHeadline: stripMarkdown(p.benefitHeadline || DEFAULT.benefitHeadline),
      benefitWords:    Array.isArray(p.benefitWords) && p.benefitWords.length > 0
        ? p.benefitWords.slice(0, 3).map(stripMarkdown) : DEFAULT.benefitWords,
      featureCaptions: (p.featureCaptions && typeof p.featureCaptions === 'object')
        ? Object.fromEntries(Object.entries(p.featureCaptions).map(([k, v]) => [k, stripMarkdown(String(v))]))
        : DEFAULT.featureCaptions,
      outroTagline: stripMarkdown(p.outroTagline || DEFAULT.outroTagline),
      narration: {
        hook:    stripMarkdown(n.hook    || DEFAULT.narration.hook),
        plain:   stripMarkdown(n.plain   || DEFAULT.narration.plain),
        feature: (n.feature && typeof n.feature === 'object')
          ? Object.fromEntries(Object.entries(n.feature).map(([k, v]) => [k, stripMarkdown(String(v))]))
          : DEFAULT.narration.feature,
        benefit: stripMarkdown(n.benefit || DEFAULT.narration.benefit),
        outro:   stripMarkdown(n.outro   || DEFAULT.narration.outro),
      },
      language,
    };
  } catch (err) {
    console.warn(`  ⚠️  Teaser copy generation failed: ${(err as Error).message} — using fallback copy.`);
    return DEFAULT;
  }
}

// ─── Background music (best-effort, reuses fetch-background-music.ts as-is) ─

async function fetchMusic(): Promise<string | null> {
  try {
    const musicPath = await fetchBackgroundMusic();
    if (!musicPath) return null;
    const dest = path.join(OUT_DIR, MUSIC_REL_PATH);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(musicPath, dest);
    return MUSIC_REL_PATH;
  } catch (err) {
    console.warn(`  ⚠️  Background music fetch failed: ${(err as Error).message}`);
    return null;
  }
}

// ─── Build teaser/demo-package.json (initial estimate; durations get
//     re-stretched against actual TTS length once narration is synthesized) ──

interface Beat { id: string; from: number; durationInFrames: number; [k: string]: unknown }

function buildInitialPackage(
  productName: string,
  picked:      EntScene[],
  content:     TeaserBridgeContent,
  brollScenes: EntBrollScene[],
  musicRelPath: string | null,
): Record<string, unknown> {
  // Spread across the WHOLE available B-roll set (products typically have 5
  // clips) rather than always grabbing the first three — those are usually
  // the exact same opening shots the Enterprise video's own cold-open already
  // uses back to back, so picking early/mid/late here gives the teaser visual
  // variety instead of literally repeating that sequence.
  const atBroll = (frac: number) => brollScenes[Math.min(brollScenes.length - 1, Math.round(frac * (brollScenes.length - 1)))];
  const hook    = brollScenes[0];
  const plain   = atBroll(0.5);
  const benefit = brollScenes[brollScenes.length - 1] ?? plain ?? hook;

  let from = 0;
  const teaserBroll:    Beat[] = [];
  const teaserFeatures: Beat[] = [];

  const pushBroll = (id: string, mode: string, durSec: number, extra: Record<string, unknown>) => {
    const dur = Math.round(durSec * FPS);
    teaserBroll.push({ id, from, durationInFrames: dur, mode, ...extra });
    from += dur;
  };
  const pushFeature = (scene: EntScene, durSec: number) => {
    const dur = Math.round(durSec * FPS);
    teaserFeatures.push({
      id: `feature-${scene.id}`, from, durationInFrames: dur,
      screenshotPath:     scene.screenshotPath,
      recordingPath:      scene.recordingPath,
      recordingStartSec:  scene.recordingStartSec,
      caption:            content.featureCaptions[scene.id],
      sourceSceneId:      scene.id,
    });
    from += dur;
  };

  pushBroll('broll-hook',  'hook',  BROLL_HOOK_SEC,  { videoPath: hook?.videoPath,    headline: content.hookHeadline });
  pushBroll('broll-plain', 'plain', BROLL_PLAIN_SEC, { videoPath: plain?.videoPath });

  const midpoint = Math.max(1, Math.ceil(picked.length / 2));
  picked.forEach((scene, i) => {
    if (i === midpoint && picked.length > 1) {
      pushBroll('broll-benefit', 'benefit', BROLL_BENEFIT_SEC, {
        videoPath: benefit?.videoPath, benefitHeadline: content.benefitHeadline, benefitWords: content.benefitWords,
      });
    }
    const isHero = i === picked.length - 1;
    pushFeature(scene, isHero ? HERO_FEATURE_SEC : FEATURE_SEC);
  });
  if (picked.length <= 1) {
    pushBroll('broll-benefit', 'benefit', BROLL_BENEFIT_SEC, {
      videoPath: benefit?.videoPath, benefitHeadline: content.benefitHeadline, benefitWords: content.benefitWords,
    });
  }

  const outroFrom = from;
  const outroDur  = Math.round(OUTRO_SEC * FPS);
  from += outroDur;

  return {
    composition: { id: 'TeaserVideo', durationInFrames: from, fps: FPS, width: 1920, height: 1080 },
    teaserBroll,
    teaserFeatures,
    teaserOutro: { from: outroFrom, durationInFrames: outroDur, productName, tagline: content.outroTagline },
    ...(musicRelPath ? { teaserMusic: { path: musicRelPath, volume: MUSIC_VOLUME, fadeOutSec: MUSIC_FADE_SEC } } : {}),
    meta: { productName, templateId: 'teaser' },
  };
}

function buildInitialVoiceScript(pkg: Record<string, unknown>, picked: EntScene[], content: TeaserBridgeContent): Record<string, unknown> {
  const teaserBroll    = pkg['teaserBroll']    as Beat[];
  const teaserFeatures = pkg['teaserFeatures'] as Beat[];
  const teaserOutro    = pkg['teaserOutro']    as Beat & { productName: string; tagline: string };

  const brollNarration: Record<string, string> = {
    'broll-hook':    content.narration.hook,
    'broll-plain':   content.narration.plain,
    'broll-benefit': content.narration.benefit,
  };
  const brollSegments = teaserBroll
    .filter(b => brollNarration[b.id])
    .map(b => ({ id: b.id, label: b.id, startSec: b.from / FPS, durationSec: Math.max(2, b.durationInFrames / FPS - 0.5), enabled: true, text: brollNarration[b.id] }));

  const featureSegments = teaserFeatures.map(f => {
    const sceneId = f['sourceSceneId'] as string;
    return {
      id: f.id, label: f.id, startSec: f.from / FPS, durationSec: Math.max(2, f.durationInFrames / FPS - 1),
      enabled: true, text: content.narration.feature[sceneId] ?? `See how ${teaserOutro.productName} brings this workflow together.`,
    };
  });

  const outroSegment = {
    id: 'outro', label: 'Outro', startSec: teaserOutro.from / FPS, durationSec: Math.max(2, teaserOutro.durationInFrames / FPS - 1),
    enabled: true, text: content.narration.outro,
  };

  const compDuration = (pkg['composition'] as { durationInFrames: number }).durationInFrames;
  return {
    voice: 'nova', model: 'tts-hd', speed: 0.95, fps: FPS, locale: content.language,
    voiceDir: TEASER_VOICE_DIR_NAME,
    totalDurationSec: Math.round((compDuration / FPS) * 10) / 10,
    segments: [...brollSegments, ...featureSegments, outroSegment],
  };
}

// ─── Synthesize narration MP3s (--no-sync: this script does its own resync
//     below rather than letting generate-voice.ts's syncTeaserTimings() touch
//     whatever demo-package.json the live .env's OUT_DIR happens to resolve
//     to — same reasoning as manual-recording-to-teaser.ts) ─────────────────

function synthesizeNarration(voiceScript: Record<string, unknown>): void {
  fs.mkdirSync(TEASER_VOICE_DIR, { recursive: true });
  fs.writeFileSync(TEASER_TMP_SCRIPT_PATH, JSON.stringify(voiceScript, null, 2), 'utf-8');

  console.log('  🎙️   Synthesizing teaser narration…');
  execSync(
    `npx ts-node --project tsconfig.scripts.json automation/generate-voice.ts ` +
    `--script "${TEASER_TMP_SCRIPT_PATH}" --output "${path.join(TEASER_VOICE_DIR, '_unused.mp4')}" --no-merge --no-sync`,
    { cwd: ROOT, stdio: 'inherit' },
  );

  fs.rmSync(TEASER_TMP_SCRIPT_PATH, { force: true });
}

/** Re-stretches every beat's duration to its actual measured narration
 *  length + TEASER_BUFFER_SEC. Feature beats are additionally capped by how
 *  much real footage is actually available before the next real scene in the
 *  SAME source file begins, so a long narration line can never bleed into a
 *  different real scene's footage. */
function resyncToActualDurations(
  pkg:            Record<string, unknown>,
  voiceScript:    Record<string, unknown>,
  allScenes:      EntScene[],
  sceneById:      Map<string, EntScene>,
): void {
  const broll    = pkg['teaserBroll']    as Beat[];
  const features = pkg['teaserFeatures'] as Beat[];
  const outro    = pkg['teaserOutro']    as Beat;

  const actualDur = (id: string): number => getMediaDurationSec(path.join(TEASER_VOICE_DIR, `${id}.mp3`));

  const beats = [...broll, ...features].sort((a, b) => a.from - b.from);
  let cursor = beats[0]?.from ?? 0;
  for (const beat of beats) {
    beat.from = cursor;
    const dur = actualDur(beat.id);
    if (dur > 0) {
      let target = dur + TEASER_BUFFER_SEC;
      const sourceSceneId = beat['sourceSceneId'] as string | undefined;
      if (sourceSceneId) {
        const scene = sceneById.get(sourceSceneId);
        if (scene) target = Math.max(MIN_FEATURE_SEC, Math.min(target, availableFootageSec(scene, allScenes)));
      }
      beat.durationInFrames = Math.ceil(target * FPS);
    }
    cursor += beat.durationInFrames;
  }

  const outroDur = actualDur('outro');
  outro.from = cursor;
  if (outroDur > 0) outro.durationInFrames = Math.ceil((outroDur + TEASER_BUFFER_SEC) * FPS);
  cursor += outro.durationInFrames;

  (pkg['composition'] as { durationInFrames: number }).durationInFrames = cursor;

  const positionById = new Map<string, Beat>();
  for (const b of beats) positionById.set(b.id, b);
  positionById.set('outro', outro);

  const segments = voiceScript['segments'] as Array<{ id: string; startSec: number; durationSec: number }>;
  for (const seg of segments) {
    const pos = positionById.get(seg.id);
    if (!pos) continue;
    seg.startSec = parseFloat((pos.from / FPS + 0.3).toFixed(3));
    const dur = actualDur(seg.id);
    if (dur > 0) seg.durationSec = dur;
  }
  voiceScript['totalDurationSec'] = parseFloat((cursor / FPS).toFixed(1));
  voiceScript['voiceReady'] = true;
}

// ─── Scoped render dir: teaser/ itself is the scoped public-dir passed to
//     `remotion render` (via render-demo.ts). Unlike the Manual Recording
//     bridge, there's no pre-existing large sibling folder to avoid here —
//     teaser/ contains ONLY what we put in it — but `recordings/` still needs
//     hardlinks of just the specific flow/broll files actually referenced,
//     since the real out/<slug>/recordings/ (177MB+ across every role) sits
//     one level up, outside this scoped dir. ───────────────────────────────

function linkOrCopy(src: string, dest: string, force = false): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) {
    if (!force) return;
    fs.rmSync(dest, { force: true });
  }
  try { fs.linkSync(src, dest); } catch { fs.copyFileSync(src, dest); }
}

/** TEASER_VOICE_DIR_NAME / MUSIC_REL_PATH are deliberately OUT_DIR-relative
 *  (needed so generate-voice.ts writes them to a non-colliding folder, and so
 *  Studio's "EnterpriseTeaserVideo" composition — public-dir === OUT_DIR —
 *  resolves them correctly). But `remotion render`'s public-dir for this
 *  package is TEASER_DIR itself (dirname of demo-package.json), so those same
 *  'teaser/…' relative strings would resolve ONE LEVEL TOO DEEP there. Mirror
 *  each such folder's contents into that extra nested spot so both contexts
 *  resolve the identical field values correctly. */
function mirrorOutDirRelativeFolderForRender(outDirRelFolder: string): void {
  const src = path.join(OUT_DIR, outDirRelFolder);
  if (!fs.existsSync(src)) return;
  const dest = path.join(TEASER_DIR, outDirRelFolder);
  for (const f of fs.readdirSync(src)) {
    if (f.startsWith('_')) continue; // skip scratch files (e.g. _synthetic-voice-script.json)
    linkOrCopy(path.join(src, f), path.join(dest, f), true);
  }
}

function linkUsedRecordings(pkg: Record<string, unknown>): void {
  const used = new Set<string>();
  for (const f of pkg['teaserFeatures'] as Beat[]) {
    const p = f['recordingPath'] as string | undefined;
    if (p) used.add(p);
    const s = f['screenshotPath'] as string | undefined;
    if (s) used.add(s);
  }
  for (const b of pkg['teaserBroll'] as Beat[]) {
    const p = b['videoPath'] as string | undefined;
    if (p) used.add(p);
  }
  for (const rel of used) {
    const src = path.join(OUT_DIR, rel);
    if (fs.existsSync(src)) linkOrCopy(src, path.join(TEASER_DIR, rel));
  }
}

function renderTeaserVideo(musicRelPath: string | null): void {
  mirrorOutDirRelativeFolderForRender(TEASER_VOICE_DIR_NAME);
  if (musicRelPath) mirrorOutDirRelativeFolderForRender(path.dirname(musicRelPath));
  console.log('\n  Rendering via render-demo.ts (reuses its chunking + FFmpeg concat)…\n');
  execSync(
    `npx ts-node --project tsconfig.scripts.json automation/render-demo.ts --input "${TEASER_PKG_PATH}"`,
    { cwd: ROOT, stdio: 'inherit' },
  );
  const renderedAt = path.join(TEASER_DIR, 'demo-video.mp4');
  if (fs.existsSync(TEASER_OUTPUT_VIDEO)) fs.rmSync(TEASER_OUTPUT_VIDEO, { force: true });
  fs.renameSync(renderedAt, TEASER_OUTPUT_VIDEO);
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  🎬  Enterprise → Teaser video');
  console.log('══════════════════════════════════════════════════════════════\n');

  fs.mkdirSync(TEASER_DIR, { recursive: true });

  if (RENDER_ONLY) {
    for (const [label, p] of [['demo-package.json', TEASER_PKG_PATH], ['voice-script.json', TEASER_VOICE_SCRIPT_PATH]] as const) {
      if (!fs.existsSync(p)) {
        console.error(`  ✗  teaser/${label} not found — nothing to render.`);
        console.error('     Run without --render-only first to build the package.');
        process.exit(1);
      }
    }
    const existingPkg = JSON.parse(fs.readFileSync(TEASER_PKG_PATH, 'utf-8'));
    console.log(`  ▶️   Rendering existing package as-is: ${(existingPkg.composition.durationInFrames / FPS).toFixed(1)}s\n`);
    linkUsedRecordings(existingPkg);
    renderTeaserVideo((existingPkg.teaserMusic?.path as string | undefined) ?? null);
    const stat = fs.statSync(TEASER_OUTPUT_VIDEO);
    console.log('\n══════════════════════════════════════════════════════════════');
    console.log('  ✅  Done!');
    console.log(`     Video  : ${TEASER_OUTPUT_VIDEO}  (${(stat.size / 1_048_576).toFixed(1)} MB)`);
    console.log('══════════════════════════════════════════════════════════════\n');
    return;
  }

  const entPkg = loadEnterprisePackage();
  const productName = entPkg.meta.productName;
  console.log(`  Product: ${productName}  |  ${entPkg.scenes.length} real scenes available`);

  const picked = pickHeroScenes(entPkg.scenes);
  console.log(`  ✓  Picked ${picked.length} hero scene(s): ${picked.map(s => `${s.id} (${s.title})`).join(', ')}`);

  console.log('  🤖  Generating teaser copy + narration…');
  const content = await generateTeaserBridgeContent(productName, picked, entPkg.benefitSlide.bullets, entPkg.presenterClose.tagline);
  console.log(`  ✓  Hook: "${content.hookHeadline}"  |  Benefit: "${content.benefitHeadline}"`);

  console.log('\n  Fetching background music (best-effort)…');
  const musicRelPath = await fetchMusic();
  console.log(musicRelPath ? `  ✓  Music ready: ${musicRelPath}` : '  ⚠️  No background music available — teaser will render silently.');

  const pkg = buildInitialPackage(productName, picked, content, entPkg.brollScenes, musicRelPath);
  const voiceScript = buildInitialVoiceScript(pkg, picked, content);

  synthesizeNarration(voiceScript);

  const sceneById = new Map(entPkg.scenes.map(s => [s.id, s]));
  resyncToActualDurations(pkg, voiceScript, entPkg.scenes, sceneById);

  fs.writeFileSync(TEASER_PKG_PATH, JSON.stringify(pkg, null, 2), 'utf-8');
  console.log(`\n  ✓  ${path.relative(ROOT, TEASER_PKG_PATH)} written`);
  fs.writeFileSync(TEASER_VOICE_SCRIPT_PATH, JSON.stringify(voiceScript, null, 2), 'utf-8');
  console.log(`  ✓  ${path.relative(ROOT, TEASER_VOICE_SCRIPT_PATH)} written`);

  linkUsedRecordings(pkg);

  const totalFrames = (pkg['composition'] as { durationInFrames: number }).durationInFrames;
  console.log(`\n  Total duration : ${totalFrames} frames = ${(totalFrames / FPS).toFixed(1)}s`);

  if (BUILD_ONLY) {
    console.log('\n  --build-only set — skipping render. Preview via "EnterpriseTeaserVideo" in Studio,');
    console.log('  or run again without --build-only to render the final MP4.\n');
    return;
  }

  renderTeaserVideo(musicRelPath);

  const stat = fs.statSync(TEASER_OUTPUT_VIDEO);
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  ✅  Done!');
  console.log(`     Video  : ${TEASER_OUTPUT_VIDEO}  (${(stat.size / 1_048_576).toFixed(1)} MB)`);
  console.log(`     Studio : open "EnterpriseTeaserVideo" in Remotion Studio`);
  console.log('══════════════════════════════════════════════════════════════\n');
}

main().catch(err => {
  console.error('\n  ✗  Error:', (err as Error).message ?? err);
  process.exit(1);
});
