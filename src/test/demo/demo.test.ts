// ── Demo Scenarios — Automated GIF Recording ────────────────────────────────
// Each test block records one feature GIF for the README.
// Run via: npm run record-demos (NOT part of the normal test suite).
//   npm run record-demos -- inbox supersede     (only some scenarios)
//
// Scenarios drive the real UI through `demo:*` messages (src/webview/demo.ts):
// a visible pointer moves to each control, then clicks, types or picks. Every
// scenario starts from the committed demo workspace (git reset in between).

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { DemoRecorder, wait } from './recorder';

// ── Configuration ───────────────────────────────────────────────────────────

const OUTPUT_DIR = process.env.DEMO_OUTPUT_DIR || path.join(__dirname, '..', '..', '..', 'media', 'demos');
const WORKSPACE_PATH = process.env.DEMO_WORKSPACE_PATH || '';
const OPEN_ITEMS_PATH = path.join(WORKSPACE_PATH, 'docs', 'open-items.md');
const DECISIONS_DIR = path.join(WORKSPACE_PATH, 'docs', 'decisions');

// Scenario filter: comma-separated list of scenario names, or empty for all
const SCENARIO_FILTER = (process.env.DEMO_SCENARIOS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

/** Check if a scenario should be recorded (empty filter = record all). */
function shouldRecord(name: string): boolean {
  return SCENARIO_FILTER.length === 0 || SCENARIO_FILTER.includes(name);
}

const GIF_WIDTH_EDITOR = 960;
const GIF_FPS = 12;
const RECORD_FPS = 15;

// ── Helpers ─────────────────────────────────────────────────────────────────

const recorder = new DemoRecorder(OUTPUT_DIR);

type Msg = Record<string, unknown>;

/** Send a demo:* message to the backlog webview (or the ADR editor with target: 'decision'). */
async function demoMessage(msg: Msg): Promise<void> {
  await vscode.commands.executeCommand('openItemsTracker._demoMessage', msg);
}

/** Send a demo message, then leave time for it to play and for the host to re-render. */
async function act(msg: Msg, ms = 1600): Promise<void> {
  await demoMessage(msg);
  await wait(ms);
}

const click = (selector: string, opts: Msg = {}, ms?: number) => act({ command: 'demo:click', selector, ...opts }, ms);
const choose = (selector: string, value: string, opts: Msg = {}, ms?: number) => act({ command: 'demo:select', selector, value, ...opts }, ms);
const hover = (selector: string, opts: Msg = {}, ms = 1400) => act({ command: 'demo:hover', selector, ...opts }, ms);
/** Type into a field; the wait grows with the text so the typing finishes first. */
const typeInto = (selector: string, value: string, opts: Msg = {}, extra = 1200) =>
  act({ command: 'demo:type', selector, value, delay: 45, ...opts }, 900 + value.length * 50 + extra);
const caption = (text: string, opts: Msg = {}) => demoMessage({ command: 'demo:caption', value: text, ...opts });
const tab = (name: 'items' | 'decisions' | 'inbox' | 'map', ms?: number) => click(`.tab-btn[data-tab="${name}"]`, {}, ms);
const item = (id: string) => `.item[data-id="${id}"]`;

function readOpenItems(): string {
  return fs.readFileSync(OPEN_ITEMS_PATH, 'utf8');
}

/** Write open-items.md from outside the editor (an agent or a teammate). */
function writeOpenItems(content: string): void {
  fs.writeFileSync(OPEN_ITEMS_PATH, content, 'utf8');
}

/** Replace the line of item `id`; an empty replacement removes it. */
function replaceLine(content: string, id: string, next: string): string {
  return content.split('\n')
    .map(l => (l.includes(`**${id}:`) ? next : l))
    .filter((l, i, all) => !(l === '' && all[i - 1] === '' && all[i + 1] !== undefined && all[i + 1].startsWith('- [')))
    .join('\n');
}

/** Back to the committed demo workspace: every scenario starts from the same files. */
async function resetWorkspace(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.files.saveAll');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  execSync('git checkout -- . && git clean -fdq', { cwd: WORKSPACE_PATH, stdio: 'ignore' });
  await wait(600);
}

async function quietly(command: string, ...args: unknown[]): Promise<void> {
  try { await vscode.commands.executeCommand(command, ...args); } catch { /* not available in this host */ }
}

/** Dismiss notifications so they do not pile up over the panel. */
const clearToasts = () => quietly('notifications.clearAll');

/** Room for the panel: no agent panel, no bottom panel; the explorer only when it matters. */
async function focusLayout(explorer = false): Promise<void> {
  await quietly('workbench.action.closeAuxiliaryBar');
  await quietly('workbench.action.closePanel');
  if (explorer) { await quietly('workbench.view.explorer'); }
  else { await quietly('workbench.action.closeSidebar'); }
}

/** Open the backlog in the Open Items editor, on the given tab. */
async function openPanel(onTab: 'items' | 'decisions' | 'inbox' | 'map' = 'items'): Promise<void> {
  await resetWorkspace();
  await focusLayout();
  const uri = vscode.Uri.file(OPEN_ITEMS_PATH);
  await vscode.commands.executeCommand('vscode.openWith', uri, 'openItemsTracker.markdownEditor');
  await wait(2200);
  await clearToasts();
  await caption('');
  await demoMessage({ command: 'demo:click', selector: `.tab-btn[data-tab="${onTab}"]` });
  await demoMessage({ command: 'demo:scrollTo', selector: '#app', value: 'top' });
  await wait(2000);
}

function adrPath(id: string): string {
  const file = fs.readdirSync(DECISIONS_DIR).find(f => f.startsWith(id + '-'));
  if (!file) { throw new Error(`${id} not found in ${DECISIONS_DIR}`); }
  return path.join(DECISIONS_DIR, file);
}

/** Record a scenario: start recording, run actions, stop, convert to GIF. */
async function recordScenario(
  name: string,
  width: number,
  actions: () => Promise<void>
): Promise<void> {
  await wait(500);

  recorder.startRecording(name, RECORD_FPS);
  try {
    await wait(800);
    await actions();
    await wait(1000);
  } finally {
    await recorder.stopRecording();
    // Captions are kept across page reloads: never carry one into the next scenario.
    await caption('');
    await caption('', { target: 'decision' });
  }

  recorder.convertToGif(name, width, GIF_FPS);
}

// ── Test Suite ───────────────────────────────────────────────────────────────

suite('Demo Recordings', function () {
  this.timeout(180_000);

  suiteSetup(async function () {
    if (!WORKSPACE_PATH || !fs.existsSync(OPEN_ITEMS_PATH)) {
      throw new Error(
        'Demo workspace not found. Run via: npm run record-demos\n' +
        `  WORKSPACE_PATH=${WORKSPACE_PATH}\n` +
        `  OPEN_ITEMS_PATH=${OPEN_ITEMS_PATH}`
      );
    }

    const ext = vscode.extensions.getExtension('Gnagnom94.open-items-tracker');
    if (!ext) {
      throw new Error('Extension Gnagnom94.open-items-tracker not found');
    }
    if (!ext.isActive) {
      console.log('  Activating extension...');
      await ext.activate();
    }

    // Wait for window to settle, then find its position
    await wait(4000);
    await focusLayout();
    // Larger UI: the GIFs are scaled down to 960 px.
    await quietly('workbench.action.zoomIn');
    const rect = recorder.findWindow();
    console.log(`  Window rect: ${rect.x},${rect.y} ${rect.width}x${rect.height}`);
  });

  suiteTeardown(async function () {
    await wait(1000);
    try { recorder.cleanupMp4Files(); } catch { /* ignore locked files */ }
    try { recorder.releaseWindow(); } catch { /* window already closed */ }
  });

  // ══ Core features (re-recorded on the v2 demo backlog) ═══════════════════

  test('stats-dashboard', async function () {
    if (!shouldRecord('stats-dashboard')) { return this.skip(); }
    console.log('  🎬 Recording: stats-dashboard');
    await openPanel();

    await recordScenario('stats-dashboard', GIF_WIDTH_EDITOR, async () => {
      await caption('Progress counts only what is implemented in the product');
      await hover('.stats', {}, 1800);
      await hover('.evidence-bar', {}, 2200);
      await click('.evidence-btn[data-evidence="Proto"]', {}, 2200);
      await click('.evidence-btn[data-evidence="all"]', {}, 1500);
    });
  });

  test('checkbox-toggle', async function () {
    if (!shouldRecord('checkbox-toggle')) { return this.skip(); }
    console.log('  🎬 Recording: checkbox-toggle');
    await openPanel();

    await recordScenario('checkbox-toggle', GIF_WIDTH_EDITOR, async () => {
      await caption('Tick an item: its markdown line is rewritten, evidence becomes Impl');
      await click(`${item('UM-3')} .item-checkbox`, {}, 2200);
      await click(`${item('UM-4')} .item-checkbox`, {}, 2200);
      await click(`${item('UM-3')} .item-checkbox`, {}, 2000);
    });
  });

  test('status-change', async function () {
    if (!shouldRecord('status-change')) { return this.skip(); }
    console.log('  🎬 Recording: status-change');
    await openPanel();

    await recordScenario('status-change', GIF_WIDTH_EDITOR, async () => {
      await caption('Change the status from its badge');
      await choose(`${item('UM-3')} .item-status-select`, 'partial', {}, 2000);
      await choose(`${item('UM-3')} .item-status-select`, 'future', {}, 2000);
      await choose(`${item('UM-3')} .item-status-select`, 'done', {}, 2200);
    });
  });

  test('add-delete', async function () {
    if (!shouldRecord('add-delete')) { return this.skip(); }
    console.log('  🎬 Recording: add-delete');
    await openPanel();

    await recordScenario('add-delete', GIF_WIDTH_EDITOR, async () => {
      await caption('Add an item where it belongs, delete it with ✕');
      await click('.btn-add-item', { index: 0 }, 900);
      await typeInto('.add-input-wrapper .inline-edit-input', 'UM-8: Email notification preferences', { submit: 'enter' }, 1800);
      await hover('.item[data-text*="Email notification"]', {}, 1200);
      await click('.item[data-text*="Email notification"] .btn-delete', {}, 2000);
    });
  });

  test('sort-filter', async function () {
    if (!shouldRecord('sort-filter')) { return this.skip(); }
    console.log('  🎬 Recording: sort-filter');
    await openPanel();

    await recordScenario('sort-filter', GIF_WIDTH_EDITOR, async () => {
      await caption('Sort, filter by status or evidence, search');
      await choose('#sortSelect', 'status', {}, 2200);
      await choose('#sortSelect', 'manual', {}, 1800);
      await click('.filter-btn[data-filter="open"]', {}, 1800);
      await click('.filter-btn[data-filter="done"]', {}, 1800);
      await click('.filter-btn[data-filter="all"]', {}, 1200);
      await click('.evidence-btn[data-evidence="Spec"]', {}, 1800);
      await click('.evidence-btn[data-evidence="all"]', {}, 1200);
      await typeInto('#searchInput', 'auth', {}, 1600);
      await typeInto('#searchInput', '', {}, 800);
    });
  });

  test('font-size', async function () {
    if (!shouldRecord('font-size')) { return this.skip(); }
    console.log('  🎬 Recording: font-size');
    await openPanel();

    await recordScenario('font-size', GIF_WIDTH_EDITOR, async () => {
      await caption('Font size per view: A− · A · A+');
      await click('#fontIncBtn', {}, 1200);
      await click('#fontIncBtn', {}, 700);
      await click('#fontIncBtn', {}, 1200);
      await click('#fontDecBtn', {}, 700);
      await click('#fontDecBtn', {}, 700);
      await click('#fontDecBtn', {}, 700);
      await click('#fontDecBtn', {}, 1200);
      await click('#fontResetBtn', {}, 1200);
    });
  });

  test('drag-drop', async function () {
    if (!shouldRecord('drag-drop')) { return this.skip(); }
    console.log('  🎬 Recording: drag-drop');
    await openPanel();

    await recordScenario('drag-drop', GIF_WIDTH_EDITOR, async () => {
      await caption('Drag the handle to reorder — the lines move in the file');
      await act({ command: 'demo:drag', selector: `${item('UM-4')} .drag-handle`, to: item('UM-3') }, 3800);
      await act({ command: 'demo:drag', selector: `${item('DSH-3')} .drag-handle`, to: item('DSH-2') }, 3800);
    });
  });

  test('git-diff', async function () {
    if (!shouldRecord('git-diff')) { return this.skip(); }
    console.log('  🎬 Recording: git-diff');
    await openPanel();

    await recordScenario('git-diff', GIF_WIDTH_EDITOR, async () => {
      await caption('An agent updates the file: changes since the last commit light up');
      await wait(1200);
      let modified = readOpenItems();
      modified = replaceLine(modified, 'UM-3',
        '- [ ] **UM-3: Dark mode & theme preference sync** 🔄 — `Impl` · Done: backend. Missing: settings screen.');
      modified = replaceLine(modified, 'UM-4',
        '- [ ] **UM-4: Profile avatar upload** — `TBD` · Storage provider still to be chosen.\n' +
        '- [ ] **UM-8: Session timeout settings** — `Spec` · Allow users to configure session length.');
      modified = replaceLine(modified, 'DSH-3', '');
      writeOpenItems(modified);
      await wait(2500);
      await hover('.git-stats-badges', {}, 1600);
      await hover(`${item('UM-3')} .item-text-content`, {}, 2200);
    });
  });

  test('undo-redo', async function () {
    if (!shouldRecord('undo-redo')) { return this.skip(); }
    console.log('  🎬 Recording: undo-redo');
    await openPanel();

    await recordScenario('undo-redo', GIF_WIDTH_EDITOR, async () => {
      await caption('Every change can be undone and redone');
      await click(`${item('UM-4')} .item-checkbox`, {}, 1800);
      await choose(`${item('UM-3')} .item-status-select`, 'partial', {}, 1800);
      await click('#undoBtn', {}, 1600);
      await click('#undoBtn', {}, 1600);
      await click('#redoBtn', {}, 1800);
    });
  });

  test('panel-views', async function () {
    if (!shouldRecord('panel-views')) { return this.skip(); }
    console.log('  🎬 Recording: panel-views');
    await resetWorkspace();
    await focusLayout(true);

    // Start with the raw markdown visible
    const uri = vscode.Uri.file(OPEN_ITEMS_PATH);
    await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
    await wait(1500);

    await recordScenario('panel-views', GIF_WIDTH_EDITOR, async () => {
      await wait(1800);
      await vscode.commands.executeCommand('vscode.openWith', uri, 'openItemsTracker.markdownEditor');
      await wait(3500);
    });
  });

  test('inline-edit', async function () {
    if (!shouldRecord('inline-edit')) { return this.skip(); }
    console.log('  🎬 Recording: inline-edit');
    await openPanel();

    await recordScenario('inline-edit', GIF_WIDTH_EDITOR, async () => {
      await caption('Click a title or a note to edit it in place');
      await click(`${item('UM-3')} .item-text-content`, {}, 700);
      await typeInto('.item .inline-edit-input', 'UM-3: Dark mode & theme preference sync', { submit: 'enter' }, 1800);
      await click(`${item('UM-2')} .item-note`, {}, 700);
      await typeInto('.item .inline-edit-input', 'Done: Google. Missing: GitHub, Apple.', { submit: 'enter' }, 2200);
    });
  });

  test('file-loading', async function () {
    if (!shouldRecord('file-loading')) { return this.skip(); }
    console.log('  🎬 Recording: file-loading');
    await resetWorkspace();
    await focusLayout(true);

    await recordScenario('file-loading', GIF_WIDTH_EDITOR, async () => {
      const uri = vscode.Uri.file(OPEN_ITEMS_PATH);
      await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
      await wait(2000);
      await vscode.commands.executeCommand('openItemsTracker.showPanel');
      await wait(3500);
    });
  });

  // ══ Decisions, inbox, skills ══════════════════════════════════════════════

  test('evidence-decisions', async function () {
    if (!shouldRecord('evidence-decisions')) { return this.skip(); }
    console.log('  🎬 Recording: evidence-decisions');
    await openPanel();

    await recordScenario('evidence-decisions', GIF_WIDTH_EDITOR, async () => {
      await caption('Every item carries its evidence and the decision that governs it');
      await hover(`${item('UM-2')} .item-evidence-select`, {}, 1600);
      await hover(`${item('UM-2')} .adr-chip`, {}, 2000);
      await caption('Ticked, but only in the prototype? Flagged');
      await act({ command: 'demo:scrollTo', selector: item('DSH-1') }, 900);
      await hover(`${item('DSH-1')} .item-issues`, {}, 2000);
      await choose(`${item('DSH-1')} .item-evidence-select`, 'Impl', {}, 2400);
      await caption('A decision chip opens the decision');
      await click(`${item('UM-2')} .adr-chip`, {}, 3000);
    });
  });

  test('decisions-tab', async function () {
    if (!shouldRecord('decisions-tab')) { return this.skip(); }
    console.log('  🎬 Recording: decisions-tab');
    await openPanel();

    await recordScenario('decisions-tab', GIF_WIDTH_EDITOR, async () => {
      await caption('The decision register: one file per decision, read in the panel');
      await tab('decisions', 2000);
      await choose('.decision-filter-status', 'superseded', {}, 1800);
      await choose('.decision-filter-status', 'all', {}, 1200);
      await typeInto('.decision-filter-q', '2FA', {}, 1500);
      await click('.decision-row[data-id="ADR-0004"]', {}, 2200);
      await caption('Parsed fields and sections; what it replaces, what it governs');
      await hover('.decision-chips .adr-chip', {}, 1600);
      await act({ command: 'demo:scrollTo', selector: '.decision-section[data-section="decision"]' }, 1600);
      await caption('Jump to a governed item in the backlog');
      await click('.decision-item-chip', {}, 3000);
    });
  });

  test('adr-editor', async function () {
    if (!shouldRecord('adr-editor')) { return this.skip(); }
    console.log('  🎬 Recording: adr-editor');
    await resetWorkspace();
    await focusLayout(true);
    const uri = vscode.Uri.file(adrPath('ADR-0006'));
    await quietly('revealInExplorer', uri);
    await wait(1200);

    const inAdr = { target: 'decision' };
    await recordScenario('adr-editor', GIF_WIDTH_EDITOR, async () => {
      await wait(800);
      await vscode.commands.executeCommand('vscode.open', uri);
      await wait(2600);
      await caption('ADR files open parsed: edit fields and sections in place', inAdr);
      await click('.decision-section-body[data-section="consequences"]', inAdr, 900);
      await typeInto('.decision-section .inline-edit-input',
        '\n\nThe login page warns GitHub users one month before the switch.',
        { ...inAdr, clear: false, submit: 'ctrlEnter', delay: 30 }, 1400);
      await choose('.decision-status-select', 'accepted', inAdr, 2400);
      await caption('Same file as markdown: Reopen Editor With… → Text Editor', inAdr);
      await wait(1800);
      await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
      await wait(3500);
    });
  });

  test('supersede', async function () {
    if (!shouldRecord('supersede')) { return this.skip(); }
    console.log('  🎬 Recording: supersede');
    await openPanel('decisions');

    await recordScenario('supersede', GIF_WIDTH_EDITOR, async () => {
      await caption('A decision changes: supersede it and mark the affected items');
      await click('.decision-row[data-id="ADR-0002"]', {}, 1800);
      await click('.decision-supersede summary', {}, 1200);
      await choose('.supersede-target', 'ADR-0006', {}, 1200);
      await typeInto('.supersede-delta', 'Today: GitHub sign-in → Target: Apple sign-in', {}, 800);
      await click('.decision-supersede [data-act="supersede"]', {}, 2800);
      await caption('Confirm: decision superseded, items marked ♻️ rework, index rebuilt');
      await click('.decision-supersede [data-act="supersede"]', {}, 3000);
      await tab('items', 1200);
      await hover(item('UM-2'), {}, 2600);
      await caption('One action, several files — undone in one step');
      await click('#undoBtn', {}, 3000);
    });
  });

  test('item-menu', async function () {
    if (!shouldRecord('item-menu')) { return this.skip(); }
    console.log('  🎬 Recording: item-menu');
    await openPanel();

    await recordScenario('item-menu', GIF_WIDTH_EDITOR, async () => {
      await caption('⋯ on an item: link a decision, create one, mark rework');
      await click(`${item('UM-3')} .btn-item-menu`, {}, 1600);
      await typeInto(`${item('UM-3')} .menu-new-title`, 'Sync user preferences through the profile API', {}, 700);
      await click(`${item('UM-3')} [data-menu="create"]`, {}, 3000);
      await clearToasts();
      await caption('ADR-0008 is created and already linked to the item');
      await tab('items', 1000);
      await hover(`${item('UM-3')} .adr-chip`, {}, 2000);
      await click(`${item('UM-3')} .adr-chip`, {}, 3000);
    });
  });

  test('inbox', async function () {
    if (!shouldRecord('inbox')) { return this.skip(); }
    console.log('  🎬 Recording: inbox');
    await openPanel();

    const entry = (text: string) => ({ scope: '.inbox-entry', scopeText: text });
    await recordScenario('inbox', GIF_WIDTH_EDITOR, async () => {
      await caption('Inbox: action items from call minutes and the diary');
      await tab('inbox', 2200);
      await hover('.inbox-similar', entry('Sync dark mode'), 1800);
      await caption('Already covered? Link it to the existing item');
      await click('[data-act="link"]', entry('Sync dark mode'), 2600);
      await clearToasts();
      await caption('New work? Import it — the next free id is suggested');
      await hover('.inbox-id', entry('Apple sign-in'), 1200);
      await click('[data-act="import"]', entry('Apple sign-in'), 3200);
      await clearToasts();
      await tab('inbox', 1500);
      await caption('Not ours? Discard it — the source line is marked, it never comes back');
      await click('[data-act="discard"]', entry('privacy policy'), 2600);
      await clearToasts();
      await click('[data-act="filter-handled"]', {}, 2600);
    });
  });

  test('ai-skills', async function () {
    if (!shouldRecord('ai-skills')) { return this.skip(); }
    console.log('  🎬 Recording: ai-skills');
    await openPanel();

    await recordScenario('ai-skills', GIF_WIDTH_EDITOR, async () => {
      await caption('Bundled AI skills: backlog, call minutes, diary');
      await wait(1000);
      void vscode.commands.executeCommand('openItemsTracker.skillStatus');
      await wait(5500);
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      await wait(800);
    });
  });

  test('provenance-lineage', async function () {
    if (!shouldRecord('provenance-lineage')) { return this.skip(); }
    console.log('  🎬 Recording: provenance-lineage');
    await openPanel();

    await recordScenario('provenance-lineage', GIF_WIDTH_EDITOR, async () => {
      await caption('Inspect the provenance chain directly inside any backlog item');
      await click(`${item('UM-6')} .btn-lineage`, {}, 2400);
      await caption('Sources, superseded ADR chain, and 1-click jump into the 2D Map');
      await hover('.item-lineage-panel .btn-lineage-open-map', {}, 1500);
      await click('.item-lineage-panel .btn-lineage-open-map', {}, 3000);
    });
  });

  test('provenance-map', async function () {
    if (!shouldRecord('provenance-map')) { return this.skip(); }
    console.log('  🎬 Recording: provenance-map');
    await openPanel('map');

    await recordScenario('provenance-map', GIF_WIDTH_EDITOR, async () => {
      await caption('2D Provenance Map: trace Sources → Decisions → Inbox → Items');
      await click('.graph-node[data-node-id="decision:ADR-0004"]', {}, 2200);
      await caption('Focus any node to isolate its full upstream and downstream chain');
      await click('[data-graph-act="focus-node"]', {}, 2600);
      await click('[data-graph-act="clear-focus"]', {}, 2200);
    });
  });

  test('check-validation', async function () {
    if (!shouldRecord('check-validation')) { return this.skip(); }
    console.log('  🎬 Recording: check-validation');
    await openPanel();

    await recordScenario('check-validation', GIF_WIDTH_EDITOR, async () => {
      await caption('In-panel Check validates Schema v2 rules, links, and ADR register');
      await click('#validateBacklogBtn', {}, 2800);
      await hover('#oitValidationBanner', {}, 2000);
      await click('#oitValDismissBtn', {}, 1500);
    });
  });
});
