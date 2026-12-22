#!/usr/bin/env node
/**
 * build-shiftline-demo.ts — Consolidates ShiftLine - Factory OS's 9 already-cut,
 * already-produced feature clips into one narrated, customer/sales-ready demo
 * video with opening/closing title cards and a background music bed.
 *
 * Unlike process-manual-recording.ts (one long raw capture -> scene detection
 * -> AI vision narration), these 9 clips are already discrete, professionally
 * cut scenes delivered in a known order (01..09) — no scene detection or AI
 * vision is needed or wanted here. The narration text below was hand-written
 * after visually verifying each clip's actual on-screen content (a mid-point
 * frame extracted from every clip) against Factory-OS-ACL-Engineering-Visual.pdf
 * and the product's catalogue copy (tagline/problem/solution/business value),
 * then budgeted to <=2.0 words/sec per clip's real duration — the safe margin
 * established after a prior product's narration drifted ~140s behind picture
 * (see memory: manual-recording voice-drift bug) because word counts weren't
 * checked against scene duration at all.
 *
 * Usage:
 *   npx ts-node --project tsconfig.scripts.json automation/build-shiftline-demo.ts
 *
 * Output:
 *   out/shiftline-factory-os/clips-demo/final-demo-video.mp4
 */

import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { execSync } from 'child_process';
import { OUT_DIR, ROOT } from './config';

dotenv.config({ path: path.resolve(__dirname, '../.env'), override: true });

// ─── Product copy (from the catalogue entry + engineering PDF) ─────────────

const PRODUCT_NAME = 'ShiftLine — Factory OS';
const TAGLINE      = 'Governed multi-agent modernization from estate discovery to evidence-backed delivery';
const CTA          = 'See how Factory OS turns your migration estate into evidence-backed delivery';

const FPS       = 30;
const OPEN_SEC  = 5;
const CLOSE_SEC = 6;

// ─── Source clips (verified against a mid-point frame of each file) ────────

const CLIPS_SOURCE_DIR =
  process.env['SHIFTLINE_CLIPS_DIR'] ??
  'C:/Users/vasu.c/Downloads/MigrationFactory-Shiftline-20260930T043942Z-1-001/MigrationFactory-Shiftline';

// Each clip is broken into multiple sub-segments, one per REAL on-screen beat —
// found by running automatic scene-cut detection on each source clip
// individually (not a single mid-point sample) and inspecting every resulting
// frame. A single narration block per clip (the first version of this script)
// described only one screen while the picture moved through 3-8 others
// underneath it — this fixes that by timing narration to the actual cuts.
// `at`/`durationSec` are seconds local to the clip; converted to the
// concatenated body's global timeline in main().
interface ClipSegment { at: number; durationSec: number; text: string }
interface ClipDef { file: string; id: string; label: string; segments: ClipSegment[] }

const CLIPS: ClipDef[] = [
  {
    file: '01-factory-os-overview.mp4', id: 'clip-01', label: 'Factory OS overview',
    segments: [
      { at: 0,  durationSec: 13, text: "Sign in once, and the whole engagement opens: fourteen workloads, three waves, one frozen plan revision, staged across Discover, Decide, Plan, Run, Prove, and Report." },
      { at: 13, durationSec: 13, text: "Discover surfaces exactly what's there, device registry, telemetry, the TVM maintenance API. Decide turns that evidence into an accountable, reviewable target architecture." },
      { at: 26, durationSec: 8,  text: "Plan sequences the waves against real effort and capacity, nothing moves forward without a dependency check." },
      { at: 34, durationSec: 15, text: "Run executes the plan as a live dependency graph, parallel work, checkpoints, and a rejection that triggers scoped re-execution, not a restart." },
      { at: 49, durationSec: 6,  text: "Prove checks every output before a human signs off." },
      { at: 55, durationSec: 10, text: "And Report closes the loop, a staged release, verified against agreed criteria, with the outcome reported honestly, limits included." },
    ],
  },
  {
    file: '02-discover-and-decide.mp4', id: 'clip-02', label: 'Discover and Decide',
    segments: [
      { at: 0,  durationSec: 10, text: "Discover starts with the real estate, fourteen workload groups, four components, and an evidence intake that flags what's missing." },
      { at: 10, durationSec: 27, text: "Behind that count is a real relationship system, not a flat list. Connected Cloud alone spans five repositories and nine workload groups, with a recorded dependency tying the maintenance API to the audit journal, alongside Mobile Experience and Partner File Exchange." },
      { at: 37, durationSec: 9,  text: "Decide recommends refactoring Connected Cloud to TypeScript on NestJS, service-oriented, on AWS Kubernetes, contracts preserved." },
      { at: 46, durationSec: 9,  text: "A human reviews it before it applies, the decision, an accepted exception, and one evidence gap still open." },
    ],
  },
  {
    file: '03-plan-and-handoff.mp4', id: 'clip-03', label: 'Plan and Handoff',
    segments: [
      { at: 0,  durationSec: 6,  text: "Plan lays out the waves, Foundation, Core, Experience." },
      { at: 6,  durationSec: 15, text: "Before it's locked, the recommended sequence is reviewed line by line, four assignments shift between waves, eighty three percent of scope already checked." },
      { at: 21, durationSec: 16, text: "Wave 2 shows twenty four points of effort against twenty nine of capacity, a fixed window, and one hard dependency, device registry first. A risk register tracks what's open." },
      { at: 37, durationSec: 7,  text: "A blackout window collides with Wave 3, the freeze holds, conflict visible." },
      { at: 44, durationSec: 11, text: "Once frozen, the plan hands off in Excel, CSV, Markdown, or JSON, the exact revision that was approved." },
    ],
  },
  {
    file: '04-live-dag-rehearsal.mp4', id: 'clip-04', label: 'Live DAG rehearsal',
    segments: [
      { at: 0,  durationSec: 14, text: "Run rehearses the plan for real, frozen baseline, every connection ready, zero blocking conflicts, before a single dependency-aware task starts moving." },
      { at: 14, durationSec: 20, text: "Watch the graph itself, three tasks running in parallel, one already complete, others queued behind a human review gate, nothing starts before its real dependency finishes." },
      { at: 34, durationSec: 17, text: "Every step stays inspectable, the exact code a task produced, the plan revision and attempt it belongs to, a graph you can follow live without losing the whole picture." },
      { at: 51, durationSec: 12, text: "When something breaks, a contract mismatch here, verification halts on that branch. The reason stays attached; recovery is one click, retry the service." },
      { at: 63, durationSec: 4,  text: "Some failures need an independent second judgment." },
      { at: 67, durationSec: 3,  text: "Every branch, every attempt, visible." },
    ],
  },
  {
    file: '05-evidence-review.mp4', id: 'clip-05', label: 'Evidence review',
    segments: [
      { at: 0,  durationSec: 6,  text: "Prove is where a finished run has to earn trust." },
      { at: 6,  durationSec: 10, text: "Every output file, the code, its contract, its verification notes, sits ready to inspect, tied to this exact attempt." },
      { at: 16, durationSec: 11, text: "Its identity travels with it, service, plan, run, attempt, fingerprint, so acceptance binds to this exact version, not just a label." },
      { at: 27, durationSec: 7,  text: "Structural checks pass, but they don't prove everything, no customer code ran, no compliance certified." },
      { at: 34, durationSec: 9,  text: "The same evidence reopens under an independent identity, a customer reviewer, not delivery." },
      { at: 43, durationSec: 12, text: "The reviewer records not just a decision, but the reason why, and once accepted, the package is eligible to move on." },
    ],
  },
  {
    file: '06-release-and-report.mp4', id: 'clip-06', label: 'Release and Report',
    segments: [
      { at: 0,  durationSec: 3,  text: "Release is a governed decision." },
      { at: 3,  durationSec: 14, text: "Before the window opens, recovery is agreed first, who owns cutover, who owns rollback, how long hypercare lasts, and what triggers a revert." },
      { at: 17, durationSec: 22, text: "Then traffic shifts in phases, ten, twenty five, fifty, a hundred percent, each phase checked against criteria the customer already agreed to, contract compatibility, error rate, latency, zero open critical exceptions. Only then is the service marked verified." },
      { at: 39, durationSec: 8,  text: "Success or rollback, both paths are explicit, and both get recorded." },
      { at: 47, durationSec: 13, text: "The report is just as honest about limits, fourteen workloads delivered in simulation, but customer outcomes stay unmeasured, and it says so." },
    ],
  },
  {
    file: '07-attention-center.mp4', id: 'clip-07', label: 'Attention Center',
    segments: [
      { at: 0,  durationSec: 14, text: "The Attention Center puts every blocking condition in one queue, eight active, five blocking delivery, two waiting on human review." },
      { at: 14, durationSec: 19, text: "Filter or search straight to the one that matters, here, a blocked Kubernetes platform connection, and see who owns it, because reading or assigning it never resolves the block." },
      { at: 33, durationSec: 12, text: "Assigning an owner records accountability, or it can be escalated or deferred with a reason, either way, the gate stays visibly blocked." },
      { at: 45, durationSec: 17, text: "Every change to that item is kept, assigned, escalated, deferred, right alongside earlier conditions superseded by a new attempt or plan, never quietly erased." },
      { at: 62, durationSec: 3,  text: "Assigned isn't resolved, it's accountable." },
    ],
  },
  {
    file: '08-access-governance.mp4', id: 'clip-08', label: 'Access Governance',
    segments: [
      { at: 0,  durationSec: 16, text: "Every connection has a named owner, GitHub Enterprise, a Kubernetes platform, Jira, each one scoped, synthetic, and never touching real infrastructure or secrets." },
      { at: 16, durationSec: 10, text: "Readiness follows connection health directly, the moment a reference expires, the whole engagement is marked blocked." },
      { at: 26, durationSec: 12, text: "Rotating a reference is deliberate, a new pointer, a recorded reason, because visibility into a connection never implies authority to change it." },
      { at: 38, durationSec: 13, text: "A read-only role can see every field on that connection, but every one of them stays disabled. Looking is not the same as touching." },
      { at: 51, durationSec: 19, text: "For real elevated access, Factory OS runs a proper break-glass flow, the requester states a purpose and duration, a different administrator has to approve it, and access counts down to zero on its own." },
      { at: 70, durationSec: 5,  text: "Reason, authority, and expiry, all recorded automatically." },
    ],
  },
  {
    file: '09-event-integrity.mp4', id: 'clip-09', label: 'Event Integrity',
    segments: [
      { at: 0,  durationSec: 7,  text: "When a sequence breaks, event 119 missing, everything halts, checked against an isolated copy." },
      { at: 7,  durationSec: 22, text: "Later arrivals get buffered, not silently reordered, nothing releases past that gap until the missing event shows up. The moment it does, the whole backlog resolves in the correct order, in one deterministic step." },
      { at: 29, durationSec: 24, text: "A duplicate, a late arrival, even a flatly contradictory copy, none of them create a second accepted record. Exactly one survives, every conflict counted. Rebuild the transport, and replay reconstructs the same sequence from the engine source." },
      { at: 53, durationSec: 13, text: "That discipline extends to what runs next, a capacity and credit model decides what's eligible now, and what's held, with a named reason for each." },
      { at: 66, durationSec: 9,  text: "Protect the sequence, and the pressure behind it stays explainable, not hidden." },
    ],
  },
];

// ─── Paths ──────────────────────────────────────────────────────────────────

const DEMO_DIR           = path.join(OUT_DIR, 'clips-demo');
const NORM_DIR           = path.join(DEMO_DIR, 'normalized-clips');
const BODY_PATH          = path.join(DEMO_DIR, 'body-muted.mp4');
const VOICE_SCRIPT_PATH  = path.join(DEMO_DIR, 'voice-script.json');
const NARRATED_PATH      = path.join(DEMO_DIR, 'body-with-voice.mp4');
const BOOKEND_DIR        = path.join(DEMO_DIR, 'bookend-render');
const BOOKEND_OPEN_PATH  = path.join(BOOKEND_DIR, 'bookend-open.mp4');
const BOOKEND_CLOSE_PATH = path.join(BOOKEND_DIR, 'bookend-close.mp4');
const FINAL_PATH         = path.join(DEMO_DIR, 'final-demo-video.mp4');

// ─── ffmpeg binary (Remotion's bundled copy) ───────────────────────────────

function findFfmpegBin(): string {
  const candidates = [
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-win32-x64-msvc', 'ffmpeg.exe'),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-darwin-arm64',   'ffmpeg'),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-darwin-x64',     'ffmpeg'),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-linux-x64-gnu',  'ffmpeg'),
    path.join(ROOT, 'node_modules', '@remotion', 'compositor-linux-arm64-gnu', 'ffmpeg'),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('Could not find Remotion bundled ffmpeg. Run `npm install` then try again.');
}

function findFfprobeBin(): string {
  return findFfmpegBin().replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
}

function getDurationSec(filePath: string): number {
  const out = execSync(
    `"${findFfprobeBin()}" -v quiet -show_entries format=duration -of csv=p=0 "${filePath}"`,
    { encoding: 'utf-8' },
  );
  const dur = parseFloat(out.trim());
  if (isNaN(dur)) throw new Error(`Could not read duration for ${filePath}`);
  return dur;
}

// ─── Step 1: normalize each pre-cut clip (consistent codec for concat) ─────

function normalizeClip(srcPath: string, destPath: string): void {
  const ffmpeg = findFfmpegBin();
  execSync(
    `"${ffmpeg}" -y -i "${srcPath}" -vf "scale=1920:1080" -r ${FPS} -an ` +
    `-c:v libx264 -crf 18 -pix_fmt yuv420p "${destPath}"`,
    { stdio: 'inherit' },
  );
}

// ─── Step 2: concat the 9 normalized (muted) clips into one body video ─────

function concatBody(normalizedPaths: string[]): void {
  const ffmpeg = findFfmpegBin();
  const inputs = normalizedPaths.map(p => `-i "${p.replace(/\\/g, '/')}"`).join(' ');
  const filterInputs = normalizedPaths.map((_, i) => `[${i}:v]`).join('');
  const cmd =
    `"${ffmpeg}" -y ${inputs} ` +
    `-filter_complex "${filterInputs}concat=n=${normalizedPaths.length}:v=1:a=0[outv]" ` +
    `-map "[outv]" -c:v libx264 -crf 18 -pix_fmt yuv420p "${BODY_PATH.replace(/\\/g, '/')}"`;
  execSync(cmd, { stdio: 'inherit' });
}

// ─── Step 3: bookends — real DemoVideo/OpeningTitleScene/ClosingCardScene ──

function renderBookends(): void {
  console.log('  🎨  Rendering opening/closing title cards…');
  fs.mkdirSync(BOOKEND_DIR, { recursive: true });

  const openFrames  = OPEN_SEC * FPS;
  const closeFrames = CLOSE_SEC * FPS;
  const bookendPkg = {
    schemaVersion: '1.0' as const,
    id: 'shiftline-demo-bookend',
    meta: {
      productName: PRODUCT_NAME, targetAudience: '', primaryBenefit: '',
      totalDurationSec: OPEN_SEC + CLOSE_SEC, totalScenes: 0, narrativeArc: '',
      generatedAt: new Date().toISOString(), journeyId: '', storyboardId: '',
    },
    composition: { id: 'DemoVideo', fps: FPS, width: 1920, height: 1080, durationInFrames: openFrames + closeFrames },
    openingCard: { from: 0, durationInFrames: openFrames, title: PRODUCT_NAME, subtitle: TAGLINE, backgroundColor: '#0a0f1a' },
    scenes: [],
    closingCard: { from: openFrames, durationInFrames: closeFrames, callToAction: CTA, productName: PRODUCT_NAME, backgroundColor: '#0a0f1a' },
  };
  fs.writeFileSync(path.join(BOOKEND_DIR, 'demo-package.json'), JSON.stringify(bookendPkg, null, 2), 'utf-8');

  const publicDirFwd = BOOKEND_DIR.replace(/\\/g, '/');
  execSync(
    `npx remotion render DemoVideo "${BOOKEND_OPEN_PATH.replace(/\\/g, '/')}" --public-dir="${publicDirFwd}" --frames=0-${openFrames - 1} --codec=h264`,
    { cwd: ROOT, stdio: 'inherit' },
  );
  execSync(
    `npx remotion render DemoVideo "${BOOKEND_CLOSE_PATH.replace(/\\/g, '/')}" --public-dir="${publicDirFwd}" --frames=${openFrames}-${openFrames + closeFrames - 1} --codec=h264`,
    { cwd: ROOT, stdio: 'inherit' },
  );

  addSilentAudioTrack(BOOKEND_OPEN_PATH);
  addSilentAudioTrack(BOOKEND_CLOSE_PATH);
}

function addSilentAudioTrack(videoPath: string): void {
  const ffmpeg = findFfmpegBin();
  const tmpPath = `${videoPath}.tmp.mp4`;
  execSync(
    `"${ffmpeg}" -y -i "${videoPath}" -f lavfi -i "anullsrc=r=44100:cl=stereo" ` +
    `-c:v copy -c:a aac -shortest -map 0:v:0 -map 1:a:0 "${tmpPath}"`,
    { stdio: 'ignore' },
  );
  fs.renameSync(tmpPath, videoPath);
}

// ─── Step 5: final assembly ─────────────────────────────────────────────────

function assembleFinalVideo(): void {
  console.log('  🎬  Assembling final video…');
  const ffmpeg = findFfmpegBin();
  const cmd = [
    `"${ffmpeg}" -y`,
    `-i "${BOOKEND_OPEN_PATH.replace(/\\/g, '/')}"`,
    `-i "${NARRATED_PATH.replace(/\\/g, '/')}"`,
    `-i "${BOOKEND_CLOSE_PATH.replace(/\\/g, '/')}"`,
    `-filter_complex "[0:v][0:a][1:v][1:a][2:v][2:a]concat=n=3:v=1:a=1[outv][outa]"`,
    `-map "[outv]" -map "[outa]"`,
    `-c:v libx264 -crf 18 -preset veryfast -c:a aac -b:a 192k`,
    `"${FINAL_PATH.replace(/\\/g, '/')}"`,
  ].join(' ');
  execSync(cmd, { stdio: 'inherit' });
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  🎥  ShiftLine - Factory OS — consolidated demo video');
  console.log('══════════════════════════════════════════════════════════════\n');

  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.mkdirSync(NORM_DIR, { recursive: true });

  // ── Verify + normalize each clip ──────────────────────────────────────────
  let cursorSec = 0;
  const segments: { id: string; label: string; startSec: number; durationSec: number; text: string; enabled: true }[] = [];
  const normalizedPaths: string[] = [];

  for (const clip of CLIPS) {
    const srcPath = path.join(CLIPS_SOURCE_DIR, clip.file);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing source clip: ${srcPath}`);
    }
    const realDur = getDurationSec(srcPath);
    console.log(`  [${clip.id}] ${clip.file}  dur=${realDur.toFixed(1)}s  (${clip.segments.length} beats)`);

    const normPath = path.join(NORM_DIR, `${clip.id}.mp4`);
    if (!fs.existsSync(normPath) || fs.statSync(normPath).size < 100_000) {
      normalizeClip(srcPath, normPath);
    } else {
      console.log(`      already normalized — skipping`);
    }
    normalizedPaths.push(normPath);

    let segTotal = 0;
    clip.segments.forEach((seg, i) => {
      const wordCount = seg.text.trim().split(/\s+/).length;
      const wps = wordCount / seg.durationSec;
      console.log(`      beat ${i + 1}: at=${seg.at}s dur=${seg.durationSec}s words=${wordCount} wps=${wps.toFixed(2)}${wps > 2.2 ? '  ⚠️  OVER BUDGET' : ''}`);
      segments.push({
        id: `${clip.id}-${i + 1}`, label: `${clip.label} (${i + 1}/${clip.segments.length})`,
        startSec: cursorSec + seg.at, durationSec: seg.durationSec,
        text: seg.text, enabled: true,
      });
      segTotal += seg.durationSec;
    });
    if (Math.abs(segTotal - realDur) > 0.01) {
      throw new Error(`${clip.id}: segment durations sum to ${segTotal}s but clip is ${realDur}s`);
    }

    cursorSec += realDur;
  }

  // ── Concat body ────────────────────────────────────────────────────────────
  if (!fs.existsSync(BODY_PATH) || fs.statSync(BODY_PATH).size < 1_000_000) {
    console.log('\n  🎬  Concatenating clips into one body video…');
    concatBody(normalizedPaths);
  } else {
    console.log('\n  ℹ️  body-muted.mp4 already exists — skipping concat.');
  }

  // ── Voice script ───────────────────────────────────────────────────────────
  const voiceScript = {
    voice: 'nova', model: 'tts-hd', speed: 0.95, fps: FPS,
    voiceDir: 'clips-demo/voice-segments',
    totalDurationSec: cursorSec,
    segments,
  };
  fs.writeFileSync(VOICE_SCRIPT_PATH, JSON.stringify(voiceScript, null, 2), 'utf-8');
  console.log(`\n  ✓  voice-script.json written (${segments.length} segments, ${cursorSec.toFixed(1)}s total)`);

  // ── Bookends ────────────────────────────────────────────────────────────────
  renderBookends();

  // ── Narration + merge ────────────────────────────────────────────────────────
  console.log('\n  🎙️   Generating narration + merging with footage…');
  execSync(
    `npx ts-node --project tsconfig.scripts.json automation/generate-voice.ts ` +
    `--script "${VOICE_SCRIPT_PATH.replace(/\\/g, '/')}" ` +
    `--video "${BODY_PATH.replace(/\\/g, '/')}" ` +
    `--output "${NARRATED_PATH.replace(/\\/g, '/')}" --no-sync`,
    { cwd: ROOT, stdio: 'inherit' },
  );

  assembleFinalVideo();

  console.log('\n══════════════════════════════════════════════════════════════');
  console.log('  ✅  Done!');
  console.log(`     Final video : ${FINAL_PATH}`);
  console.log('══════════════════════════════════════════════════════════════\n');
}

main().catch(e => {
  console.error('\n💥 Fatal:', e instanceof Error ? e.message : e);
  process.exit(1);
});
