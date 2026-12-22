/**
 * agentInteractionLoop.ts — per-page exhaustive interaction loop for Agent Recording.
 *
 * Classify-then-act-on-the-same-element-handle discipline: every element is
 * enumerated with a real, unique selector (interactionEnumerator.ts) and classified
 * from that same handle's own text/attributes (interactionSafety.ts) — the loop never
 * re-searches the page by text after classifying, which is the structural fix for the
 * `has-text()` substring trap already hit once in this project's history (a click on
 * "Acknowledge" matched a filter tab labeled "ACKNOWLEDGED" because has-text() searches
 * the whole page by substring; classifying and acting on one already-bound handle can't
 * do that).
 */

import type { Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { enumerateInteractiveElements } from './interactionEnumerator';
import type { EnumeratedElement } from './interactionEnumerator';
import { classifyElement, loadSafetyOverridesFromEnv } from './interactionSafety';
import type { SafetyCategory } from './interactionSafety';
import { generateFillValue } from './syntheticFill';

export interface SkipRecord {
  role:            string;
  pageId:          string;
  pageUrl:         string;
  selector:        string;
  text?:           string;
  ariaLabel?:      string;
  tag:             string;
  category:        'risky-skip';
  matchedPattern?: string;
  reason:          string;
}

export interface AgentPageResult {
  pageId:         string;
  url:            string;
  role:           string;
  startSec:       number;
  endSec:         number;
  elementsFound:  number;
  clicked:        number;
  filled:         number;
  skipped:        SkipRecord[];
  screenshotPath: string;
  truncated:      boolean;
}

const CONSENT_ACCEPT_SELECTOR =
  'button:has-text("Accept & Continue"), button:has-text("Accept All"), ' +
  'button:has-text("I Agree"), button:has-text("I Understand")';

/**
 * Scrolls the page's scrollable container from top to bottom in bounded steps so
 * below-the-fold content actually appears on the recorded video — clicking alone only
 * visits whatever happens to hold an interactive element, and long pages (comfort
 * charts, calendars, tables) can have plenty of content with nothing clickable in it.
 * Always ends back at the top so the next action (element interaction, or another
 * tab's own scroll-through) starts from a known position.
 */
/** Finds the app's actual scroll container in-page — same selector router.js itself
 *  uses to reset scroll position, since many SPA shells scroll an inner content div
 *  (fixed sidebar/header) rather than the document itself. */
const SCROLLER_PROBE = `
  (() => {
    const inner = document.querySelector('.fl-main, .dash-scroll');
    if (inner && inner.scrollHeight > inner.clientHeight + 1) return inner;
    return document.scrollingElement || document.documentElement;
  })()
`;

async function scrollThroughPage(page: Page): Promise<void> {
  try {
    const metrics = await page.evaluate(`(() => {
      const el = ${SCROLLER_PROBE};
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    })()`) as { scrollHeight: number; clientHeight: number };
    const { scrollHeight, clientHeight } = metrics;
    if (scrollHeight <= clientHeight * 1.15) return; // effectively no scroll to show

    const step = Math.max(clientHeight * 0.85, 200);
    const maxSteps = 6; // bound total time on very long pages
    let position = 0;
    let steps = 0;
    while (position < scrollHeight - clientHeight && steps < maxSteps) {
      position = Math.min(position + step, scrollHeight - clientHeight);
      await page.evaluate(`(() => {
        const el = ${SCROLLER_PROBE};
        el.scrollTo({ top: ${position}, behavior: 'smooth' });
      })()`);
      await page.waitForTimeout(650);
      steps++;
    }
    await page.evaluate(`(() => {
      const el = ${SCROLLER_PROBE};
      el.scrollTo({ top: 0, behavior: 'auto' });
    })()`);
    await page.waitForTimeout(300);
  } catch { /* best-effort — scrolling issues shouldn't abort the page loop */ }
}

async function suppressPopups(page: Page): Promise<void> {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(200);
  try {
    const checkbox = page.locator('input[type="checkbox"]:visible').first();
    if (await checkbox.isVisible({ timeout: 400 }).catch(() => false)) {
      await checkbox.check({ timeout: 800 }).catch(() => {});
    }
    const accept = page.locator(CONSENT_ACCEPT_SELECTOR).first();
    if (await accept.isVisible({ timeout: 800 }).catch(() => false)) {
      await accept.click({ timeout: 1000 }).catch(() => {});
    }
  } catch { /* best-effort */ }
  await page.keyboard.press('Escape').catch(() => {});
}

function toSafetySignal(el: EnumeratedElement) {
  return {
    tag:            el.tag,
    role:           el.kind === 'tab' ? 'tab' : undefined,
    text:           el.text,
    ariaLabel:      el.ariaLabel,
    title:          el.title,
    inputType:      el.inputType,
    href:           el.href,
    sameOrigin:     el.sameOrigin,
    insideForm:     el.insideForm,
    formFieldCount: el.formFieldCount,
  };
}

export interface AgentPageLoopOptions {
  screenshotDir: string;
  maxElements?:  number;
}

export async function runAgentPageLoop(
  page:    Page,
  pageId:  string,
  url:     string,
  role:    string,
  t0:      number,
  opts:    AgentPageLoopOptions,
): Promise<AgentPageResult> {
  const startSec = (Date.now() - t0) / 1000;
  const skipped: SkipRecord[] = [];
  const overrides = loadSafetyOverridesFromEnv();

  let elementsFound = 0;
  let clicked = 0;
  let filled = 0;
  let truncated = false;

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForTimeout(1200);

    // Some SPAs render a fully authenticated shell but silently bounce a hard
    // page-load of a deep route back to a default page (e.g. dashboard) via a
    // client-side-only route guard, even though the route renders correctly when
    // reached through the app's own in-page navigation. Confirmed on this exact
    // app family (see record-app-clips.ts's recordClip() for the sibling fix) —
    // without this, every route past the first collapses into one repeated screen.
    // Try one client-side navigation (History API + popstate) before accepting we
    // landed somewhere other than what was requested.
    try {
      const requestedPath = new URL(url).pathname.replace(/\/$/, '');
      const landedPath    = new URL(page.url()).pathname.replace(/\/$/, '');
      if (landedPath !== requestedPath) {
        await page.evaluate((path) => {
          window.history.pushState({}, '', path);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, requestedPath);
        await page.waitForTimeout(1200);
      }
    } catch { /* not a path-based SPA that responds to popstate — keep original page */ }

    await suppressPopups(page);

    // Show the page's default content top-to-bottom before touching anything —
    // clicking alone only ever visits whatever happens to sit near an interactive
    // element, so a long page (charts, tables, calendars) with nothing clickable
    // below the fold would otherwise never appear on the recorded video at all.
    await scrollThroughPage(page);

    const { elements, truncated: wasTruncated } = await enumerateInteractiveElements(page, { maxElements: opts.maxElements });
    truncated = wasTruncated;
    elementsFound = elements.length;

    // Order: safe-reveal first (settle the page into any tab/accordion states),
    // then form fields, then links last (never clicked here — navigation is owned
    // by the outer BFS crawl, not this per-page loop).
    const classified = elements.map(el => ({ el, classification: classifyElement(toSafetySignal(el), overrides) }));
    const order: Record<SafetyCategory, number> = { 'safe-reveal': 0, 'safe-fill': 1, 'safe-navigate': 2, 'risky-skip': 3 };
    classified.sort((a, b) => order[a.classification.category] - order[b.classification.category]);

    for (const { el, classification } of classified) {
      if (classification.category === 'risky-skip') {
        skipped.push({
          role, pageId, pageUrl: url, selector: el.selector,
          text: el.text, ariaLabel: el.ariaLabel, tag: el.tag,
          category: 'risky-skip', matchedPattern: classification.matchedPattern, reason: classification.reason,
        });
        continue;
      }

      if (classification.category === 'safe-navigate') {
        continue; // logged/queued by the outer DiscoveryAgent BFS, not clicked here
      }

      // Tabs are enumerated once up front, but clicking one commonly triggers a full
      // re-render of the tab bar itself (confirmed live on this exact app: DEVICE_TABS'
      // renderAll() replaces every tab button's DOM node on switch) — the stamped
      // `data-agent-el-id` selector from the original enumeration pass goes stale after
      // the FIRST successful tab click, silently no-op'ing every tab after it. Re-resolve
      // by exact accessible name at click time instead of trusting the stale selector.
      // Exact-match (not has-text()) avoids the substring trap documented at the top of
      // this file (Acknowledge vs ACKNOWLEDGED).
      const locator = (el.kind === 'tab' && el.text)
        ? page.getByRole('tab', { name: el.text, exact: true }).first()
        : page.locator(el.selector).first();

      if (classification.category === 'safe-fill') {
        const fill = generateFillValue({
          label: el.text || el.ariaLabel || el.title || '', inputType: el.inputType,
          tag: el.kind === 'select' ? 'select' : el.kind === 'textarea' ? 'textarea' : 'input',
          options: el.options, placeholder: undefined, required: el.required,
        });
        try {
          if (fill.action === 'fill' && fill.value !== undefined) {
            await locator.click({ timeout: 1500 }).catch(() => {});
            await locator.fill(fill.value, { timeout: 2000 });
            filled++;
          } else if (fill.action === 'select' && fill.value !== undefined) {
            await locator.selectOption({ value: fill.value }, { timeout: 2000 });
            filled++;
          } else if (fill.action === 'check') {
            await locator.check({ timeout: 1500 }).catch(() => {});
            filled++;
          }
          // fill.action === 'skip' → intentionally not filled (password/PII/consent)
        } catch { /* best-effort — a failed fill shouldn't abort the page loop */ }
        // Unlike safe-reveal (below), this had no settle wait at all — filling
        // several fields back-to-back with zero pause between them visibly
        // flickers on video whenever a fill triggers a reaction (a custom
        // dropdown/autocomplete opening, a validation message, a date-picker),
        // since the next field gets touched before that animation finishes.
        await page.waitForTimeout(400);
        continue;
      }

      // safe-reveal
      try {
        await locator.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(250);
        await locator.click({ timeout: 1500 });
        clicked++;
        await page.waitForTimeout(600);
        await suppressPopups(page);
        // A tab switch swaps in a whole new content panel (a chart, a calendar, a
        // table) — scroll through it too, not just the page's original default tab,
        // or "clicked every tab" would still only ever show each tab's very top.
        if (el.kind === 'tab') await scrollThroughPage(page);
      } catch { /* best-effort — a failed click shouldn't abort the page loop */ }
    }
  } catch { /* navigation failure — fall through and still return a (mostly empty) result */ }

  const screenshotPath = path.join(opts.screenshotDir, `${pageId}.png`);
  try {
    fs.mkdirSync(opts.screenshotDir, { recursive: true });
    await page.screenshot({ path: screenshotPath, type: 'png' });
  } catch { /* best-effort */ }

  // Hold on the finished page before cutting to the next one. Without this, a
  // page with few/no safe elements to click or fill (nav-settle + a handful of
  // 0ms risky-skips) is on screen for barely ~1-2s — too fast for a viewer to
  // actually register what screen they're looking at in the final walkthrough.
  await page.waitForTimeout(3000);

  const endSec = (Date.now() - t0) / 1000;
  return { pageId, url, role, startSec, endSec, elementsFound, clicked, filled, skipped, screenshotPath, truncated };
}
