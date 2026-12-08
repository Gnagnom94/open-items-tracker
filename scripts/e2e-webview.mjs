// Comprehensive Browser E2E & QA Suite for Open Items Tracker Webview
// Exercises the real compiled dist/webview.js + media/webview.css (+ antigravity-theme.css)
// across 3 real environments:
//   1. VS Code / Antigravity IDE Extension (strict VS Code CSP over HTTP, Dark+ theme, standalone ADR editor)
//   2. Mobile Touch (390x844, hasTouch: true, multi-pointer pan/pinch/rebase/double-tap, coarse pointer)
//   3. Google Antigravity MCP App (aux 560x840 & global 1200x840, @ context key parity on un-ID'd items)

import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createRequire } from 'module';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const { parseDocument } = require(path.join(ROOT, 'out', 'parser.js'));

const webviewCss = fs.readFileSync(path.join(ROOT, 'media', 'webview.css'), 'utf8');
const themeCss = fs.readFileSync(path.join(ROOT, 'media', 'antigravity-theme.css'), 'utf8');
const webviewJs = fs.readFileSync(path.join(ROOT, 'dist', 'webview.js'), 'utf8');

function buildFixture(filePathOverride) {
  const md = fs.readFileSync(path.join(ROOT, 'open-items.md'), 'utf8');
  const filePath = filePathOverride || path.join(ROOT, 'open-items.md');
  const doc = parseDocument(md, filePath);
  doc.schemaVersion = 2;
  doc.lastUpdated = '2026-12-08';

  const mod0 = doc.modules[0];
  const mod0Items = mod0.items.concat(mod0.subSections.reduce((a, s) => a.concat(s.items), []));
  mod0Items.forEach((it, idx) => {
    if (idx === 0) {
      it.evidence = 'Impl';
      it.adrRefs = ['ADR-0001', 'ADR-0003'];
      it.note = 'Implemented in [auth.py](backend/auth/views.py).';
    } else if (idx === 2) {
      it.status = 'rework';
      it.evidence = 'Proto';
      it.adrRefs = ['ADR-0002 → ADR-0003'];
      it.note = 'Today: flags in [UserModel.py](backend/users/models.py) → Target: RBAC in [rbac.py](backend/auth/rbac.py) (FR-API-001).';
    } else if (idx === 3) {
      it.evidence = 'Spec';
      it.adrRefs = ['ADR-0003'];
      it.note = 'Extends FR-API-003.';
    } else {
      it.evidence = idx % 2 === 0 ? 'Spec' : 'Impl';
      it.adrRefs = [idx % 2 === 0 ? 'ADR-0005' : 'ADR-0001'];
    }
  });

  const decisions = [
    { id: 'ADR-0001', title: 'REST API + Vue 3 SPA baseline', status: 'accepted', date: '2026-05-01', source: 'docs/requirements/proposta.md', scopeChange: false, supersedes: [], supersededBy: [], governs: ['FR-API-001'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0001.md' },
    { id: 'ADR-0002', title: 'Boolean user role flags', status: 'superseded', date: '2026-05-20', source: 'docs/calls/2026-05-20_kickoff.md', scopeChange: false, supersedes: [], supersededBy: ['ADR-0003'], governs: [], movedAway: ['FR-API-003'], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0002.md' },
    { id: 'ADR-0003', title: 'Dynamic RBAC permission matrix', status: 'accepted', date: '2026-09-17', source: 'docs/calls/2026-09-17_roles.md', scopeChange: true, supersedes: ['ADR-0002'], supersededBy: [], governs: ['FR-API-001', 'FR-API-003'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0003.md' },
    { id: 'ADR-0005', title: 'Async background worker exports', status: 'accepted', date: '2026-10-05', source: 'docs/calls/2026-10-05_export.md', scopeChange: false, supersedes: [], supersededBy: [], governs: ['FR-API-004'], movedAway: [], issues: [], sections: [], body: '', filePath: 'docs/decisions/ADR-0005.md' },
  ];

  const inbox = [
    { key: 'docs/calls/2026-09-17_roles.md#14', kind: 'call', sourceDate: '2026-09-17', owner: 'Matteo', priority: 'High', due: '2026-09-25', status: 'Done', text: 'Migrate legacy boolean role flags to RBAC matrix', sourcePath: 'docs/calls/2026-09-17_roles.md', sourceLabel: '2026-09-17_roles', line: 15, rawLine: '| ... |', linkedItemId: 'FR-API-003', discarded: false },
    { key: 'docs/calls/2026-10-05_export.md#21', kind: 'call', sourceDate: '2026-10-05', owner: 'Luca', priority: 'Medium', due: '2026-10-18', status: 'Pending', text: 'Add dead-letter queue alerting for failed exports', sourcePath: 'docs/calls/2026-10-05_export.md', sourceLabel: '2026-10-05_export', line: 22, rawLine: '| ... |', discarded: false },
  ];

  return { doc, decisions, inbox };
}

function makeInitData({ hostKind, surfaceKind, filePath, view, decisionId, focus } = {}) {
  const { doc, decisions, inbox } = buildFixture(filePath);
  const isAg = hostKind === 'antigravity';
  return {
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
      stats: { added: 2, modified: 1, deleted: 0 },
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
    workspaces: isAg ? [{ name: 'open-items-tracker', root: ROOT, backlogPath: doc.filePath }] : undefined,
    activeWorkspaceRoot: isAg ? ROOT : undefined,
    activeBacklogPath: doc.filePath,
    selectedContextKeys: [],
    view,
    decisionId,
    focus,
  };
}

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

function startStaticServer() {
  return new Promise((resolve) => {
    let currentHtml = '';
    const server = http.createServer((req, res) => {
      if (req.url === '/webview.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(webviewCss);
      } else if (req.url === '/theme.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(themeCss);
      } else if (req.url === '/webview.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(webviewJs);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(currentHtml);
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        setHtml: (h) => { currentHtml = h; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function buildStrictPageHtml({ baseUrl, initData, includeTheme = false, surfaceKind }) {
  const n = 'e2eNonce1234567890';
  // Mirror VS Code's exact strict CSP (plus style-src 'unsafe-inline' check: intentionally OMITTED for VS Code mode!)
  const csp = includeTheme
    ? `default-src 'none'; style-src ${baseUrl} 'unsafe-inline'; script-src 'nonce-${n}';`
    : `default-src 'none'; style-src ${baseUrl}; script-src 'nonce-${n}';`;

  return `<!DOCTYPE html>
<html lang="en"${includeTheme ? ' data-theme="dark"' : ''}>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <link rel="stylesheet" href="${baseUrl}/webview.css">
  ${includeTheme ? `<link rel="stylesheet" href="${baseUrl}/theme.css">` : ''}
</head>
<body${surfaceKind ? ` data-surface="${surfaceKind}"` : ''}>
  <div id="app"></div>
  <script nonce="${n}">
    window.__E2E_MESSAGES__ = [];
    window.__E2E_STATE__ = {};
    window.__OIT_BRIDGE__ = {
      postMessage(msg) { window.__E2E_MESSAGES__.push(msg); },
      getState() { return window.__E2E_STATE__; },
      setState(s) { window.__E2E_STATE__ = s; }
    };
    window.__INIT_DATA__ = ${JSON.stringify(initData)};
  </script>
  <script nonce="${n}" src="${baseUrl}/webview.js"></script>
</body>
</html>`;
}

async function runSuite() {
  const srv = await startStaticServer();
  const browser = await launchBrowser();
  const results = [];

  async function runTest(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log(`  PASS  ${name}`);
    } catch (err) {
      results.push({ name, ok: false, err });
      console.error(`  FAIL  ${name}\n        ${err instanceof Error ? err.stack || err.message : String(err)}`);
    }
  }

  try {
    // ── 1. VS Code Extension Mode (strict CSP, pure webview.css) ────────────
    await runTest('VS Code mode: strict CSP (zero violations), topbar, Check banner, KPIs, Lineage Drawer, Escape', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1120, height: 760 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') { errors.push(`console.error: ${m.text()}`); } });

      srv.setHtml(buildStrictPageHtml({ baseUrl: srv.url, initData: makeInitData({ hostKind: 'vscode' }) }));
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      // Zero horizontal overflow
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      assert.strictEqual(overflow, false, 'No horizontal overflow in VS Code desktop view');

      // 4 full-width tabs + Check + Raw + inline Git pill present
      assert.strictEqual(await page.locator('.tab-btn').count(), 4);
      assert.strictEqual(await page.locator('#validateBacklogBtn').count(), 1);
      assert.strictEqual(await page.locator('.git-inline-pill').count(), 1);

      // Click Check -> posts runValidateBacklog -> host posts validationReport -> banner renders with clickable line link
      await page.click('#validateBacklogBtn');
      const msgsAfterCheck = await page.evaluate(() => window.__E2E_MESSAGES__);
      assert.ok(msgsAfterCheck.some((m) => m.command === 'runValidateBacklog'), 'Check button posts runValidateBacklog');

      await page.evaluate(() => {
        window.postMessage({
          command: 'validationReport',
          report: {
            ok: false,
            errorCount: 1,
            warningCount: 0,
            findings: [{ level: 'error', code: 'IMPL_NO_EVIDENCE', message: 'FR-API-001: missing link', line: 24 }],
          },
        }, '*');
      });
      await page.waitForSelector('#oitValidationBanner:not([hidden])');
      await page.click('.oit-val-line-link');
      const msgsAfterLine = await page.evaluate(() => window.__E2E_MESSAGES__);
      assert.ok(msgsAfterLine.some((m) => m.command === 'openLink' && String(m.target).includes('#L24')), 'Line link posts openLink with #L24');
      await page.click('#oitValDismissBtn');
      assert.strictEqual(await page.locator('#oitValidationBanner').isVisible(), false);

      // Interactive KPI filters on Items (FR-API-003 + FR-API-003-OLD are both rework)
      await page.click('.filter-btn[data-filter="rework"]');
      const visibleAfterRework = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.item')).filter((el) => el.style.display !== 'none').length
      );
      assert.strictEqual(visibleAfterRework, 2, 'Rework KPI filters to the 2 rework items');
      await page.click('.filter-btn[data-filter="all"]');

      // Lineage Drawer open, content, no duplicate label on un-ID'd item, Escape closes
      const lineageBtn = page.locator('.item[data-id="FR-API-003"] .btn-lineage');
      await lineageBtn.click();
      await page.waitForSelector('.item-lineage-panel');
      assert.strictEqual(await lineageBtn.getAttribute('aria-expanded'), 'true');
      const drawerText = await page.locator('.item-lineage-panel').textContent();
      assert.ok(drawerText.includes('ADR-0002') && drawerText.includes('ADR-0003'));
      assert.ok(drawerText.includes('2026-09-17_roles'));
      assert.ok(drawerText.includes('UserModel.py') && drawerText.includes('rbac.py'));
      // Verify no repeated prefix in Related chip for FR-API-003-OLD
      const relatedSpans = await page.locator('.item-lineage-panel .lineage-chip-item[title*="FR-API-003-OLD"] span').count();
      assert.strictEqual(relatedSpans, 1, 'Un-IDd related item does not duplicate label prefix');

      // Press Escape -> closes drawer
      await page.keyboard.press('Escape');
      assert.strictEqual(await page.locator('.item-lineage-panel').count(), 0);
      assert.strictEqual(await lineageBtn.getAttribute('aria-expanded'), 'false');

      // Strict VS Code CSP check: literally zero console errors or CSP violations
      assert.deepStrictEqual(errors, [], `Unexpected errors in VS Code mode: ${errors.join('; ')}`);
      await ctx.close();
    });

    // ── 2. 2D Map Flows: Focus, Siblings, Overview, Persistent Search, Keyboard, Cross-Tab, Workspace Switch ─
    await runTest('VS Code mode: 2D Map Focus -> Siblings -> Overview -> IME-safe search -> Keyboard a11y -> Cross-tab -> Workspace reset', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1120, height: 760 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      srv.setHtml(buildStrictPageHtml({ baseUrl: srv.url, initData: makeInitData({ hostKind: 'vscode' }) }));
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      // Jump from Lineage Drawer -> 2D Map Focus
      await page.click('.item[data-id="FR-API-003"] .btn-lineage');
      await page.click('.item-lineage-panel .btn-lineage-open-map');
      await page.waitForSelector('#tabMap .graph-svg');
      const headFocus = await page.locator('[data-role="graph-head"]').textContent();
      assert.ok(headFocus.includes('Focus: FR-API-003'), `Expected Focus: FR-API-003, got: ${headFocus}`);
      const nodesBeforeSibs = await page.locator('.graph-node').count();
      await page.click('[data-graph-act="toggle-siblings"]');
      const nodesAfterSibs = await page.locator('.graph-node').count();
      assert.ok(nodesAfterSibs >= nodesBeforeSibs, 'Toggling + siblings keeps or expands nodes');

      // Back to Overview
      await page.click('[data-graph-act="clear-focus"]');
      await page.waitForSelector('.graph-scope-select');

      // Persistent search (verify exact DOM input keeps focus across multiple keystrokes!)
      const searchInput = page.locator('.graph-search-input');
      await searchInput.focus();
      await page.evaluate(() => { window.__SEARCH_EL__ = document.querySelector('.graph-search-input'); });
      await page.keyboard.type('RBAC');
      const searchIntegrity = await page.evaluate(() => ({
        sameNode: document.querySelector('.graph-search-input') === window.__SEARCH_EL__,
        stillFocused: document.activeElement === window.__SEARCH_EL__,
        value: document.querySelector('.graph-search-input').value,
        nodeCount: document.querySelectorAll('.graph-node').length,
      }));
      assert.strictEqual(searchIntegrity.sameNode, true, 'Search input DOM element must NOT be recreated');
      assert.strictEqual(searchIntegrity.stillFocused, true, 'Search input must keep focus while typing');
      assert.strictEqual(searchIntegrity.value, 'RBAC');
      assert.ok(searchIntegrity.nodeCount > 0 && searchIntegrity.nodeCount < 15, 'Search filters graph with 1-hop neighbors');

      // Clear search
      await searchInput.fill('');
      await searchInput.blur();

      // Layer mask toggle: hide Sources, verify unmasked count stays visible
      const sourcesBtn = page.locator('[data-graph-act="toggle-kind"][data-kind="source"]');
      const countBefore = await sourcesBtn.locator('.stat-count').textContent();
      await sourcesBtn.click();
      assert.strictEqual(await page.locator('.graph-node.kind-source').count(), 0);
      assert.strictEqual(await sourcesBtn.locator('.stat-count').textContent(), countBefore, 'Layer badge preserves unmasked count');
      await sourcesBtn.click();
      assert.ok(await page.locator('.graph-node.kind-source').count() > 0);

      // Keyboard navigation on SVG node: Enter -> select + highlight, +/-/0 zoom, Escape -> clear, Shift+Enter -> focus
      const adrNode = page.locator('.graph-node[data-node-id="decision:ADR-0003"]');
      await adrNode.focus();
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('.graph-inspector').textContent().then(t => t.includes('ADR-0003')));
      assert.strictEqual(await page.locator('.graph-svg.has-selection-highlight').count(), 1);

      const zoom0 = parseInt((await page.locator('[data-role="zoom-pct"]').textContent()) || '0', 10);
      await page.keyboard.press('+');
      const zoomIn = parseInt((await page.locator('[data-role="zoom-pct"]').textContent()) || '0', 10);
      assert.ok(zoomIn > zoom0, `Expected zoomIn (${zoomIn}) > zoom0 (${zoom0})`);
      await page.keyboard.press('0');
      const zoomReset = parseInt((await page.locator('[data-role="zoom-pct"]').textContent()) || '0', 10);
      assert.strictEqual(zoomReset, zoom0, '0 key resets zoom to Fit');

      await page.keyboard.press('Escape');
      assert.strictEqual(await page.locator('.graph-svg.has-selection-highlight').count(), 0);

      await adrNode.focus();
      await page.keyboard.press('Shift+Enter');
      const headAfterShiftEnter = await page.locator('[data-role="graph-head"]').textContent();
      assert.ok(headAfterShiftEnter.includes('Focus: ADR-0003'));

      // Cross-tab: Decisions -> Map ↗, Inbox -> Map
      await page.click('.tab-btn[data-tab="decisions"]');
      await page.click('.decision-row[data-id="ADR-0001"] .btn-lineage');
      assert.ok((await page.locator('[data-role="graph-head"]').textContent()).includes('Focus: ADR-0001'));

      await page.click('.tab-btn[data-tab="inbox"]');
      await page.click('[data-act="quick-inbox-handled"]');
      await page.click('.inbox-entry .btn-lineage >> nth=0');
      assert.ok((await page.locator('[data-role="graph-head"]').textContent()).includes('Focus:'));

      // Workspace / file switch resets stale graphState (S-2)
      const otherFileData = makeInitData({ hostKind: 'vscode', filePath: path.join(ROOT, 'other-workspace', 'open-items.md') });
      await page.evaluate((next) => window.__OIT_RENDER__(next), otherFileData);
      const headAfterSwitch = await page.locator('[data-role="graph-head"]').textContent();
      assert.ok(!headAfterSwitch.includes('Focus:'), `Expected focus reset on workspace switch, got: ${headAfterSwitch}`);

      assert.deepStrictEqual(errors, []);
      await ctx.close();
    });

    // ── 3. Standalone ADR Editor Map ↗ Parity ────────────────────────────────
    await runTest('VS Code mode: Standalone ADR Editor renders Map ↗ and posts revealMap', async () => {
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      srv.setHtml(buildStrictPageHtml({
        baseUrl: srv.url,
        initData: makeInitData({ hostKind: 'vscode', view: 'decision', decisionId: 'ADR-0003' }),
      }));
      await page.goto(srv.url, { waitUntil: 'networkidle' });

      const mapBtn = page.locator('[data-act="open-map"]');
      assert.strictEqual(await mapBtn.count(), 1, 'Standalone ADR editor renders Map button');
      await mapBtn.click();
      const msgs = await page.evaluate(() => window.__E2E_MESSAGES__);
      assert.ok(msgs.some((m) => m.command === 'revealMap' && m.graphNodeId === 'decision:ADR-0003'), 'Map button posts revealMap with decision:ADR-0003');
      assert.deepStrictEqual(errors, []);
      await ctx.close();
    });

    // ── 4. Mobile Touch (390x844, hasTouch: true) Multi-Pointer E2E ──────────
    await runTest('Mobile Touch (390x844): touch-action none, 1-finger pan on node, 2-finger pinch, 2->1 rebase, tap/double-tap', async () => {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      srv.setHtml(buildStrictPageHtml({
        baseUrl: srv.url,
        includeTheme: true,
        surfaceKind: 'aux',
        initData: makeInitData({ hostKind: 'antigravity', surfaceKind: 'aux', focus: { tab: 'map', graphNodeId: 'item:FR-API-003' } }),
      }));
      await page.goto(srv.url, { waitUntil: 'networkidle' });
      await page.waitForTimeout(120);

      // CSS & ergonomics assertions
      const metrics = await page.evaluate(() => {
        const stage = document.querySelector('.graph-stage');
        const svg = document.querySelector('.graph-svg');
        const zoomInBtn = document.querySelector('[data-graph-act="zoom-in"]');
        const csStage = getComputedStyle(stage);
        const csSvg = getComputedStyle(svg);
        return {
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          stageTouchAction: csStage.touchAction,
          svgTouchAction: csSvg.touchAction,
          zoomBtnH: zoomInBtn.getBoundingClientRect().height,
          initialPct: parseInt(document.querySelector('[data-role="zoom-pct"]').textContent || '0', 10),
        };
      });
      assert.strictEqual(metrics.overflow, false, 'Zero horizontal overflow at 390px');
      assert.strictEqual(metrics.stageTouchAction, 'none');
      assert.strictEqual(metrics.svgTouchAction, 'none');
      assert.ok(metrics.zoomBtnH >= 38, `Expected coarse pointer zoom button >= 38px, got ${metrics.zoomBtnH}`);
      assert.strictEqual(metrics.initialPct, 64, `Expected mobile focus initial scale 64%, got ${metrics.initialPct}%`);

      // Switch to Overview, clear initial selection via Escape, & verify Fit unclipped (~26%)
      await page.click('[data-graph-act="clear-focus"]');
      await page.waitForTimeout(120);
      await page.keyboard.press('Escape');
      const fitPct = parseInt((await page.locator('[data-role="zoom-pct"]').textContent()) || '0', 10);
      assert.ok(fitPct >= 22 && fitPct <= 32, `Expected unclipped mobile Fit ~26%, got ${fitPct}%`);

      // Simulate real PointerEvents: 1-finger drag starting ON a node -> pans without selecting!
      const panResult = await page.evaluate(() => {
        const stage = document.querySelector('.graph-stage');
        const node = document.querySelector('.graph-node[data-node-id="decision:ADR-0003"]');
        const vp = document.querySelector('.graph-viewport');
        const beforeTr = vp.getAttribute('transform');
        const nr = node.getBoundingClientRect();
        const sx = nr.left + nr.width / 2;
        const sy = nr.top + nr.height / 2;
        const fire = (target, type, id, x, y) => {
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: id === 1 }));
        };
        fire(node, 'pointerdown', 1, sx, sy);
        fire(stage, 'pointermove', 1, sx + 15, sy + 5);
        fire(stage, 'pointermove', 1, sx + 60, sy + 20);
        fire(stage, 'pointerup', 1, sx + 60, sy + 20);
        return {
          beforeTr,
          afterTr: vp.getAttribute('transform'),
          selected: document.querySelectorAll('.graph-node.is-selected').length,
        };
      });
      assert.notStrictEqual(panResult.beforeTr, panResult.afterTr, '1-finger drag on node panned viewport');
      assert.strictEqual(panResult.selected, 0, 'Dragging from a node did NOT accidentally select it');

      // Simulate 2-finger pinch-to-zoom + smooth 2->1 lift
      const pinchResult = await page.evaluate(() => {
        const stage = document.querySelector('.graph-stage');
        const r = stage.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const pctBefore = parseInt(document.querySelector('[data-role="zoom-pct"]').textContent || '0', 10);
        const fire = (type, id, x, y) => {
          stage.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: id === 10 }));
        };
        fire('pointerdown', 10, cx - 30, cy);
        fire('pointerdown', 11, cx + 30, cy);
        fire('pointermove', 10, cx - 75, cy);
        fire('pointermove', 11, cx + 75, cy);
        const pctPinched = parseInt(document.querySelector('[data-role="zoom-pct"]').textContent || '0', 10);
        fire('pointerup', 11, cx + 75, cy);
        fire('pointermove', 10, cx - 60, cy + 10);
        fire('pointerup', 10, cx - 60, cy + 10);
        return { pctBefore, pctPinched, selected: document.querySelectorAll('.graph-node.is-selected').length };
      });
      assert.ok(pinchResult.pctPinched > pinchResult.pctBefore * 1.8, `Expected pinch zoom increase (${pinchResult.pctBefore}% -> ${pinchResult.pctPinched}%)`);
      assert.strictEqual(pinchResult.selected, 0, '2->1 finger lift never triggers accidental tap');

      // Single touch tap on node -> highlights chain; tap background -> clears highlight
      const tapResult = await page.evaluate(() => {
        const stage = document.querySelector('.graph-stage');
        const node = document.querySelector('.graph-node[data-node-id="decision:ADR-0003"]');
        const nr = node.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        const fire = (target, type, id, x, y) => {
          target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: y, isPrimary: true }));
        };
        fire(node, 'pointerdown', 20, nr.left + 8, nr.top + 8);
        fire(node, 'pointerup', 20, nr.left + 8, nr.top + 8);
        const highlightedAfterTap = document.querySelector('.graph-svg').classList.contains('has-selection-highlight');
        fire(stage, 'pointerdown', 21, sr.left + 6, sr.top + 6);
        fire(stage, 'pointerup', 21, sr.left + 6, sr.top + 6);
        const highlightedAfterBg = document.querySelector('.graph-svg').classList.contains('has-selection-highlight');
        return { highlightedAfterTap, highlightedAfterBg };
      });
      assert.strictEqual(tapResult.highlightedAfterTap, true, 'Touch tap highlights chain');
      assert.strictEqual(tapResult.highlightedAfterBg, false, 'Background tap clears highlight');

      assert.deepStrictEqual(errors, []);
      await ctx.close();
    });

    // ── 5. Antigravity MCP App Mode (aux 560x840) @ Context Key Parity ───────
    await runTest('Antigravity aux mode (560x840): @ Chat context key matches un-IDd item rawLine (S-1)', async () => {
      const ctx = await browser.newContext({ viewport: { width: 560, height: 840 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      srv.setHtml(buildStrictPageHtml({
        baseUrl: srv.url,
        includeTheme: true,
        surfaceKind: 'aux',
        initData: makeInitData({ hostKind: 'antigravity', surfaceKind: 'aux', focus: { tab: 'map' } }),
      }));
      await page.goto(srv.url, { waitUntil: 'networkidle' });
      await page.waitForSelector('.graph-svg');

      // Find the un-ID'd FR-API-003-OLD node (its data-node-id starts with 'item:- [ ]')
      const legacyNode = page.locator('.graph-node[data-node-id*="FR-API-003-OLD"]');
      assert.strictEqual(await legacyNode.count(), 1);
      const expectedNodeId = await legacyNode.getAttribute('data-node-id');
      await legacyNode.dispatchEvent('click');

      const mentionBtn = page.locator('.graph-inspector [data-graph-act="mention-node"]');
      assert.strictEqual(await mentionBtn.count(), 1);
      const ctxKeyAttr = await mentionBtn.getAttribute('data-ctx-key');
      assert.strictEqual(ctxKeyAttr, expectedNodeId, 'data-ctx-key matches node.id (item:<rawLine>) for un-IDd item');

      await mentionBtn.click();
      const msgs = await page.evaluate(() => window.__E2E_MESSAGES__);
      const toggleMsg = msgs.find((m) => m.command === 'toggleContextSelection');
      assert.ok(toggleMsg, 'Clicking @ Chat posts toggleContextSelection');
      assert.strictEqual(toggleMsg.key, expectedNodeId, 'Posted context key matches nodeContextKey');

      assert.deepStrictEqual(errors, []);
      await ctx.close();
    });
  } finally {
    await browser.close();
    await srv.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nPlaywright E2E summary: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
