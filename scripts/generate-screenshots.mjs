// Generates high-resolution README & documentation screenshots using Playwright
// against the real compiled dist/webview.js and media/*.css assets.
// Covers VS Code Dark+ (webview.css only), Antigravity MCP App (aux + global),
// and Mobile Touch (390x844).

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const { parseDocument } = require(path.join(ROOT, 'out', 'parser.js'));

const OUT_DIR = path.join(ROOT, 'media', 'screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });

const webviewCss = fs.readFileSync(path.join(ROOT, 'media', 'webview.css'), 'utf8');
const themeCss = fs.readFileSync(path.join(ROOT, 'media', 'antigravity-theme.css'), 'utf8');
const webviewJs = fs.readFileSync(path.join(ROOT, 'dist', 'webview.js'), 'utf8');

function buildFixtureData() {
  const md = fs.readFileSync(path.join(ROOT, 'open-items.md'), 'utf8');
  const doc = parseDocument(md, path.join(ROOT, 'open-items.md'));
  doc.schemaVersion = 2;
  doc.lastUpdated = '2026-12-08';

  const mod0 = doc.modules[0];
  const mod0Items = mod0.items.concat(mod0.subSections.reduce((a, s) => a.concat(s.items), []));
  mod0Items.forEach((it, idx) => {
    if (idx === 0) {
      it.evidence = 'Impl';
      it.adrRefs = ['ADR-0001', 'ADR-0003'];
      it.note = 'Implemented in [auth.py](backend/auth/views.py) and [LoginView.vue](frontend/src/LoginView.vue).';
    } else if (idx === 1) {
      it.evidence = 'Impl';
      it.adrRefs = ['ADR-0001'];
      it.note = 'Refresh endpoint in [tokens.py](backend/auth/tokens.py).';
    } else if (idx === 2) {
      it.status = 'rework';
      it.evidence = 'Proto';
      it.adrRefs = ['ADR-0002 → ADR-0003'];
      it.note = 'Today: boolean flags in [UserModel.py](backend/users/models.py) → Target: RBAC matrix in [rbac.py](backend/auth/rbac.py) (FR-API-001).';
    } else if (idx === 3) {
      it.evidence = 'Spec';
      it.adrRefs = ['ADR-0003'];
      it.note = 'Extends FR-API-003 with audit trail.';
    } else {
      it.evidence = idx % 2 === 0 ? 'Spec' : 'Impl';
      it.adrRefs = [idx % 2 === 0 ? 'ADR-0005' : 'ADR-0001'];
    }
  });

  const decisions = [
    { id: 'ADR-0001', title: 'REST API + Vue 3 SPA baseline architecture', status: 'accepted', date: '2026-05-01', source: 'docs/requirements/proposta-tecnica.md', scopeChange: false, supersedes: [], supersededBy: [], governs: ['FR-API-001', 'FR-API-002'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0001.md' },
    { id: 'ADR-0002', title: 'User roles via is_admin / is_editor boolean flags', status: 'superseded', date: '2026-05-20', source: 'docs/calls/2026-05-20_kickoff-auth.md', scopeChange: false, supersedes: [], supersededBy: ['ADR-0003'], governs: [], movedAway: ['FR-API-003'], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0002.md' },
    { id: 'ADR-0003', title: 'Dynamic RBAC permission matrix per module and role', status: 'accepted', date: '2026-09-17', source: 'docs/calls/2026-09-17_revisione-ruoli.md', scopeChange: true, supersedes: ['ADR-0002'], supersededBy: [], governs: ['FR-API-001', 'FR-API-003'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0003.md' },
    { id: 'ADR-0004', title: 'Synchronous monolithic CSV/Excel export endpoint', status: 'superseded', date: '2026-06-10', source: 'docs/diary/2026-06-10/gnagnom94/10-00_export.md', scopeChange: false, supersedes: [], supersededBy: ['ADR-0005'], governs: [], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0004.md' },
    { id: 'ADR-0005', title: 'Async background worker for heavy exports and notifications', status: 'accepted', date: '2026-10-05', source: 'docs/calls/2026-10-05_performance-export.md', scopeChange: false, supersedes: ['ADR-0004'], supersededBy: [], governs: ['FR-API-004'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0005.md' },
  ];

  const inbox = [
    { key: 'docs/calls/2026-09-17_revisione-ruoli.md#14', kind: 'call', sourceDate: '2026-09-17', owner: 'Matteo', priority: 'High', due: '2026-09-25', status: 'Done', text: 'Remove legacy is_admin/is_editor boolean flags and migrate to RBAC matrix', sourcePath: 'docs/calls/2026-09-17_revisione-ruoli.md', sourceLabel: '2026-09-17_revisione-ruoli', line: 15, rawLine: '| ... |', linkedItemId: 'FR-API-003', discarded: false },
    { key: 'docs/diary/2026-10-05/gnagnom94/15-10_api-keys.md#8', kind: 'diary', sourceDate: '2026-10-05', owner: 'Matteo', text: 'Support machine-to-machine API keys with per-token rate limiting', sourcePath: 'docs/diary/2026-10-05/gnagnom94/15-10_api-keys.md', sourceLabel: '15-10_api-keys', line: 9, rawLine: '- [ ] ...', linkedItemId: 'FR-API-004', discarded: false },
    { key: 'docs/calls/2026-10-05_performance-export.md#21', kind: 'call', sourceDate: '2026-10-05', owner: 'Luca', priority: 'Medium', due: '2026-10-18', status: 'Pending', text: 'Add webhook retry backoff and dead-letter queue alerting', sourcePath: 'docs/calls/2026-10-05_performance-export.md', sourceLabel: '2026-10-05_performance-export', line: 22, rawLine: '| ... |', discarded: false },
  ];

  return { doc, decisions, inbox };
}

const VSCODE_DARK_VARS = `
:root {
  color-scheme: dark;
  --vscode-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --vscode-editor-font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --vscode-font-size: 13px;
  --vscode-editor-background: #1e1e1e;
  --vscode-foreground: #d4d4d4;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-disabledForeground: #6e6e6e;
  --vscode-panel-border: #333333;
  --vscode-focusBorder: #007fd4;
  --vscode-sideBarSectionHeader-background: #252526;
  --vscode-list-hoverBackground: rgba(255, 255, 255, 0.05);
  --vscode-textCodeBlock-background: #252526;
  --vscode-button-background: #0e639c;
  --vscode-button-foreground: #ffffff;
  --vscode-button-hoverBackground: #1177bb;
  --vscode-button-secondaryBackground: #3a3d41;
  --vscode-button-secondaryForeground: #ffffff;
  --vscode-button-secondaryHoverBackground: #45494e;
  --vscode-badge-background: #4d4d4d;
  --vscode-badge-foreground: #ffffff;
  --vscode-input-background: #252526;
  --vscode-input-foreground: #d4d4d4;
  --vscode-input-border: #3c3c3c;
  --vscode-input-placeholderForeground: #8c8c8c;
  --vscode-dropdown-background: #252526;
  --vscode-dropdown-foreground: #d4d4d4;
  --vscode-dropdown-border: #3c3c3c;
  --vscode-textLink-foreground: #3794ff;
  --vscode-textLink-activeForeground: #4da6ff;
  --vscode-testing-iconPassed: #73c991;
  --vscode-charts-orange: #d18616;
  --vscode-charts-purple: #b180d7;
  --vscode-charts-blue: #3794ff;
  --vscode-charts-red: #f14c4c;
  --vscode-charts-yellow: #cca700;
  --vscode-editorWarning-foreground: #cca700;
  --vscode-errorForeground: #f48771;
  --vscode-gitDecoration-addedResourceForeground: #73c991;
  --vscode-gitDecoration-modifiedResourceForeground: #e2c08d;
  --vscode-diffEditor-insertedTextBackground: rgba(115, 201, 145, 0.16);
  --vscode-diffEditor-removedTextBackground: rgba(241, 76, 76, 0.16);
}`;

const ANTIGRAVITY_DARK_VARS = `
:root[data-theme="dark"] {
  --color-background-primary: #101010;
  --color-background-secondary: #1a1a1a;
  --color-text-primary: #cccccc;
  --color-text-secondary: #9a9a9a;
  --color-text-inverse: #111111;
  --color-border-primary: #2c2c2c;
  --color-ring-primary: #E18D00;
}`;

function buildHtml({ hostKind, surfaceKind, initialTab, focus, postScript, selectedKeys = [] }) {
  const { doc, decisions, inbox } = buildFixtureData();
  const isAg = hostKind === 'antigravity';
  const initData = {
    data: doc,
    settings: {
      defaultSort: 'manual',
      collapseByDefault: false,
      showDoneItems: true,
      showFutureItems: true,
      gitIntegration: true,
      gitHighlight: true,
      gitShowInlineDiff: false,
      undoRedoStackSize: 50,
      fontSize: 13,
    },
    historyState: { hasUndo: true, hasRedo: false },
    gitState: {
      isRepo: true,
      status: 'dirty',
      stats: { added: 3, modified: 2, deleted: 0 },
      itemStatus: {},
      itemDiffHtml: {},
      itemNoteDiffHtml: {},
      deletedItems: {},
    },
    register: { decisions, dirPath: 'docs/decisions', unknownRefs: {} },
    inbox,
    isFixedFile: !isAg,
    hostKind: isAg ? 'antigravity' : undefined,
    surfaceKind: isAg ? surfaceKind : undefined,
    chatContextEnabled: isAg && surfaceKind === 'aux',
    workspaces: isAg ? [{ name: 'open-items-tracker', root: ROOT, backlogPath: path.join(ROOT, 'open-items.md') }] : undefined,
    activeWorkspaceRoot: isAg ? ROOT : undefined,
    activeBacklogPath: path.join(ROOT, 'open-items.md'),
    selectedContextKeys: selectedKeys,
    focus,
  };

  return `<!DOCTYPE html>
<html lang="en"${isAg ? ' data-theme="dark"' : ''}>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    ${isAg ? ANTIGRAVITY_DARK_VARS : VSCODE_DARK_VARS}
    ${webviewCss}
    ${isAg ? themeCss : ''}
  </style>
</head>
<body${isAg ? ` data-surface="${surfaceKind}"` : ''}>
  <div id="app"></div>
  <script>
    window.__OIT_BRIDGE__ = {
      postMessage() {},
      getState() { return { activeTab: ${JSON.stringify(initialTab)} }; },
      setState() {}
    };
  </script>
  <script>${webviewJs}</script>
  <script>
    window.__OIT_RENDER__(${JSON.stringify(initData)});
    ${postScript || ''}
  </script>
</body>
</html>`;
}

const SHOTS = [
  {
    file: 'vscode-items-topbar.png',
    viewport: { width: 1120, height: 760 },
    hasTouch: false,
    html: buildHtml({
      hostKind: 'vscode',
      initialTab: 'items',
      focus: { tab: 'items' },
    }),
  },
  {
    file: 'provenance-lineage-drawer.png',
    viewport: { width: 960, height: 860 },
    hasTouch: false,
    html: buildHtml({
      hostKind: 'vscode',
      initialTab: 'items',
      focus: { tab: 'items' },
      postScript: `setTimeout(() => { const b = document.querySelector('.item[data-id="FR-API-003"] .btn-lineage'); if (b) { b.click(); window.scrollTo(0, 110); } }, 40);`,
    }),
  },
  {
    file: 'provenance-map-focus.png',
    viewport: { width: 1120, height: 760 },
    hasTouch: false,
    html: buildHtml({
      hostKind: 'vscode',
      initialTab: 'map',
      focus: { tab: 'map', graphNodeId: 'item:FR-API-003' },
    }),
  },
  {
    file: 'provenance-map-overview.png',
    viewport: { width: 1200, height: 820 },
    hasTouch: false,
    html: buildHtml({
      hostKind: 'antigravity',
      surfaceKind: 'global',
      initialTab: 'map',
      focus: { tab: 'map' },
      postScript: `setTimeout(() => { const n = document.querySelector('.graph-node[data-node-id="decision:ADR-0003"]'); if (n) n.dispatchEvent(new MouseEvent('click', { bubbles: true })); }, 80);`,
    }),
  },
  {
    file: 'antigravity-aux-pane.png',
    viewport: { width: 560, height: 920 },
    hasTouch: false,
    html: buildHtml({
      hostKind: 'antigravity',
      surfaceKind: 'aux',
      initialTab: 'items',
      focus: { tab: 'items' },
      selectedKeys: ['item:FR-API-003', 'decision:ADR-0003'],
      postScript: `setTimeout(() => { const b = document.querySelector('.item[data-id="FR-API-003"] .btn-lineage'); if (b) { b.click(); window.scrollTo(0, 130); } }, 40);`,
    }),
  },
  {
    file: 'provenance-map-mobile.png',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    html: buildHtml({
      hostKind: 'antigravity',
      surfaceKind: 'aux',
      initialTab: 'map',
      focus: { tab: 'map', graphNodeId: 'item:FR-API-003' },
    }),
  },
];

async function launchBrowser() {
  const attempts = [
    () => chromium.launch(),
    () => chromium.launch({ channel: 'chrome' }),
    () => chromium.launch({ channel: 'msedge' }),
  ];
  let lastErr;
  for (const fn of attempts) {
    try { return await fn(); } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

async function run() {
  const browser = await launchBrowser();
  const errors = [];
  try {
    for (const shot of SHOTS) {
      const ctx = await browser.newContext({
        viewport: shot.viewport,
        deviceScaleFactor: 2,
        hasTouch: shot.hasTouch,
        isMobile: shot.hasTouch,
      });
      const page = await ctx.newPage();
      page.on('pageerror', (err) => errors.push(`${shot.file}: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') { errors.push(`${shot.file} console.error: ${msg.text()}`); }
      });
      await page.setContent(shot.html, { waitUntil: 'load' });
      await page.waitForTimeout(260);
      const outPath = path.join(OUT_DIR, shot.file);
      await page.screenshot({ path: outPath });
      console.log(`Captured ${path.relative(ROOT, outPath)} (${shot.viewport.width}x${shot.viewport.height})`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  if (errors.length > 0) {
    console.error('Errors during screenshot generation:\n' + errors.join('\n'));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
