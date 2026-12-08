// Build script for the isolated Antigravity App plugin target.
// Produces a self-contained bundle in dist/plugin/open-items-tracker/ containing:
// 1. sidecars/panel/ -> appears under "+ -> Extensions -> Open Items" & sidecar:// links
// 2. mcp/server.mjs + mcp/app.html -> 18 granular Fail-Fast MCP tools + SEP-1865 MCP App UI
// Both share state.json and <5ms real-time activity.jsonl events.

const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const OUT_ROOT = path.join(ROOT, 'dist', 'plugin', 'open-items-tracker');
const SIDECAR_DIR = path.join(OUT_ROOT, 'sidecars', 'panel');
const MCP_DIR = path.join(OUT_ROOT, 'mcp');
const HOOKS_DIR = path.join(OUT_ROOT, 'hooks');
const ASSETS_DIR = path.join(OUT_ROOT, 'assets');
const SKILLS_OUT_DIR = path.join(OUT_ROOT, 'skills');

const production = process.argv.includes('--production');

function copyDirRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function escapeInlineStyle(css) {
  return css.replace(/<\/style/gi, '<\\/style');
}

function escapeInlineScript(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}

const SIDECAR_INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Open Items</title>
  <script src="/preload.js"></script>
  <link rel="stylesheet" href="/antigravity-theme.css">
  <link rel="stylesheet" href="/webview.css">
</head>
<body>
  <div id="dropOverlay" class="drop-overlay hidden">
    <div class="drop-message">&#128194; Drop open-items.md here</div>
  </div>
  <div id="app"></div>
  <script src="/sidecar-client.js"></script>
  <script src="/webview.js"></script>
</body>
</html>
`;

const PLUGIN_MCP_GUIDANCE = `

---

## Antigravity Plugin Integration (Granular MCP Tools, Fail-Fast Guardrails & Live Side Pane)

When running inside Google Antigravity with the **Open Items Tracker** plugin enabled:

1. **Always use the granular MCP tools** (server \`open-items-tracker_open-items-tracker\`) rather than raw text edits whenever inspecting or mutating \`open-items.md\`, \`docs/decisions/ADR-*.md\`, or \`docs/calls/\` / \`docs/diary/\` Inbox entries. Every tool enforces Schema v2 and Decision Register invariants (Fail-Fast) and streams real-time visual feedback (\`<10ms\`) to the user's open **Open Items** Side Pane:
   - **Panel & Diagnostics**:
     - \`open_tracker_panel\`: open or focus the interactive Open Items panel on a specific \`tab\` (\`items\`, \`decisions\`, \`inbox\`), \`itemId\`, or \`decisionId\`. You can also surface a one-click Side Pane pill in chat with \`[Open Items](sidecar://open-items-tracker/panel/)\`.
     - \`get_backlog_status\`: inspect coverage, evidence breakdown, validation counts, unknown ADR refs, pending Inbox count, and Git diff status.
     - \`validate_backlog\`: run full Schema v2 + Decision Register validation (broken links with relocation hints, \`CHECKED_NOT_IMPL\`, \`SUPERSEDED_GOVERNANCE\`, \`REWORK_NO_ARROW\`, \`REWORK_NO_DELTA\`, \`DUP_ID\`, \`ADR_SUPERSEDED_ORPHAN\`).
   - **Items Domain**:
     - \`list_items\` / \`get_item\`: query or inspect individual items with their governing ADRs and related Inbox entries.
     - \`create_item\`: create an item with auto-assigned sequential ID, status, evidence (\`Impl\` requires a verified repo file link; \`Proto\` paths are rejected for \`Impl\`), ADR refs, and notes.
     - \`update_item\`: update status, evidence, title, note, ADR refs, or transition to \`rework\` (\`reworkFromAdr\`, \`reworkToAdr\`, \`reworkDelta: "Oggi: ... -> Target: ..."\`). Blocks invalid transitions such as reopening under a superseded ADR or downgrading a completed item without a reason.
     - \`archive_item\`: move an obsolete or absorbed item to \`Archivio\` with \`absorbedBy\` or \`reason\` (never delete tracked v2 items).
     - \`manage_structure\`: add/rename/delete empty modules or sub-sections.
   - **Decisions (ADR) Domain**:
     - \`list_decisions\` / \`get_decision\`: list or inspect ADRs, sections, supersession chains, and governed items.
     - \`create_decision\`: create \`ADR-NNNN-<slug>.md\`, populate structured sections (\`Contesto\`, \`Decisione\`, \`Conseguenze\`, \`Note\`), optionally attach to items, and regenerate \`decisions/README.md\`.
     - \`update_decision\`: update frontmatter or sections (blocks in-place edits of \`Decisione\` on \`accepted\` ADRs; supersede instead).
     - \`supersede_decision\`: support both \`mode: "global"\` (retires old ADR, marks selected items \`rework\`) and \`mode: "item_override"\` (*Specific beats baseline*: keeps baseline ADR \`accepted\` while overriding specific items to the new ADR).
   - **Inbox Domain**:
     - \`list_inbox\`: list action items from \`docs/calls/\` and \`docs/diary/\` with similarity warnings against existing backlog items.
     - \`import_inbox_item\`: import an unhandled action item into \`open-items.md\` and write \`-> <ID>\` into the call/diary source (blocks likely duplicates unless \`allowSimilar: true\`).
     - \`link_inbox_item\` / \`discard_inbox_item\`: link an Inbox entry to an existing item ID or discard non-backlog tasks with source back-reference.
2. **User \`@\` Selections & Comments**: When the user stages items, modules, sub-sections (\`###\`), ADRs, ADR sections, or Inbox rows with \`@\` and \`+ Aggiungi al contesto\` in the Open Items Side Pane, the \`PreInvocation\` hook automatically injects \`<open_items_selected_context>\` into the turn (and you can also inspect live staged selections on demand via \`get_selected_context\`).
`;

async function buildPlugin() {
  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(SIDECAR_DIR, { recursive: true });
  fs.mkdirSync(MCP_DIR, { recursive: true });
  fs.mkdirSync(HOOKS_DIR, { recursive: true });
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const [mcpClientBundle, webviewBundle] = await Promise.all([
    // 1. MCP App browser bridge (@modelcontextprotocol/ext-apps)
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'mcp-app-client.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      minify: production,
      sourcemap: false,
      define: {
        __PLUGIN_VERSION__: JSON.stringify(PKG.version),
      },
      logLevel: 'warning',
    }),

    // 2. Shared Webview UI bundle (used by both Sidecar and MCP App)
    esbuild.build({
      entryPoints: [path.join(ROOT, 'src', 'webview', 'webviewMain.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      minify: production,
      sourcemap: false,
      logLevel: 'warning',
    }),

    // 3. Sidecar backend (+ -> Extensions -> Open Items)
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'sidecar-main.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      minify: production,
      sourcemap: false,
      external: ['sidecar_sdk'],
      outfile: path.join(SIDECAR_DIR, 'main.mjs'),
      logLevel: 'warning',
    }),

    // 4. Sidecar browser bridge
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'sidecar-client.ts')],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      minify: production,
      sourcemap: false,
      outfile: path.join(SIDECAR_DIR, 'sidecar-client.js'),
      logLevel: 'warning',
    }),

    // 5. MCP Stdio server + resource host (ESM Node)
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'mcp-main.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      minify: production,
      sourcemap: false,
      define: {
        __PLUGIN_VERSION__: JSON.stringify(PKG.version),
      },
      outfile: path.join(MCP_DIR, 'server.mjs'),
      logLevel: 'warning',
    }),

    // 6. PreInvocation lifecycle hook for passive @ context & comments injection
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'inject-context.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      minify: production,
      sourcemap: false,
      outfile: path.join(HOOKS_DIR, 'inject-context.mjs'),
      logLevel: 'warning',
    }),
  ]);

  const themeCss = fs.readFileSync(path.join(ROOT, 'media', 'antigravity-theme.css'), 'utf8');
  const webviewCss = fs.readFileSync(path.join(ROOT, 'media', 'webview.css'), 'utf8');
  const clientJs = mcpClientBundle.outputFiles[0].text;
  const webviewJs = webviewBundle.outputFiles[0].text;

  // Write Sidecar assets (+ -> Extensions -> Open Items)
  fs.writeFileSync(path.join(SIDECAR_DIR, 'index.html'), SIDECAR_INDEX_HTML, 'utf8');
  fs.writeFileSync(path.join(SIDECAR_DIR, 'antigravity-theme.css'), themeCss, 'utf8');
  fs.writeFileSync(path.join(SIDECAR_DIR, 'webview.css'), webviewCss, 'utf8');
  fs.writeFileSync(path.join(SIDECAR_DIR, 'webview.js'), webviewJs, 'utf8');

  const sidecarManifest = {
    command: 'node',
    args: ['main.mjs'],
    restart_policy: 'always',
    display_name: 'Open Items',
    description: 'Interactive backlog, ADR decision register, and call/diary inbox panel for open-items.md in the active workspace.',
    has_web_ui: true,
    agent_permissions: {
      allows_user_interactions: false,
    },
    ui_config: {
      display_name: 'Open Items',
      views: [
        {
          path: '/',
          entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
          title: 'Open Items',
        },
      ],
    },
  };
  fs.writeFileSync(path.join(SIDECAR_DIR, 'sidecar.json'), JSON.stringify(sidecarManifest, null, 2) + '\n', 'utf8');

  // Write single-file MCP App HTML (ui://open-items-tracker/app.html)
  const appHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Open Items</title>
  <style>${escapeInlineStyle(themeCss)}\n${escapeInlineStyle(webviewCss)}</style>
</head>
<body>
  <div id="dropOverlay" class="drop-overlay hidden">
    <div class="drop-message">&#128194; Drop open-items.md here</div>
  </div>
  <div id="app"></div>
  <script>${escapeInlineScript(clientJs)}</script>
  <script>${escapeInlineScript(webviewJs)}</script>
</body>
</html>
`;
  fs.writeFileSync(path.join(MCP_DIR, 'app.html'), appHtml, 'utf8');

  // Manifests & static assets
  const pluginManifest = {
    name: 'open-items-tracker',
    displayName: 'Open Items Tracker',
    description: 'Visualize, edit, and reconcile open-items.md backlogs, ADR decision registers, and call/diary inboxes in Antigravity with a live Side Pane UI, granular Fail-Fast MCP tools, and bundled skills.',
    version: PKG.version,
    author: {
      name: 'Matteo Atzeni',
      url: 'https://github.com/Gnagnom94',
    },
    homepage: 'https://github.com/Gnagnom94/open-items-tracker',
    repository: PKG.repository,
    logo: 'assets/logo.svg',
    suggestedPrompts: [
      "Open the Open Items panel and scan this project's documentation and codebase to update docs/open-items.md",
      'Validate open-items.md against docs/decisions/ and reconcile any items needing rework',
      'Review pending action items in the Inbox from recent call minutes and diary entries',
    ],
  };

  const mcpConfig = {
    mcpServers: {
      'open-items-tracker': {
        command: 'node',
        args: ['${PLUGIN_ROOT}/mcp/server.mjs', '--data-dir=${PLUGIN_DATA}'],
      },
    },
  };

  const hooksConfig = {
    'open-items-context': {
      PreInvocation: [
        {
          type: 'command',
          command: 'node hooks/inject-context.mjs',
          timeout: 5,
        },
      ],
    },
  };

  fs.writeFileSync(path.join(OUT_ROOT, 'plugin.json'), JSON.stringify(pluginManifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(OUT_ROOT, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(OUT_ROOT, 'hooks.json'), JSON.stringify(hooksConfig, null, 2) + '\n', 'utf8');
  fs.copyFileSync(path.join(ROOT, 'resources', 'icon.svg'), path.join(ASSETS_DIR, 'logo.svg'));
  fs.copyFileSync(path.join(ROOT, 'plugin-src', 'README.md'), path.join(OUT_ROOT, 'README.md'));

  copyDirRecursive(path.join(ROOT, 'skills'), SKILLS_OUT_DIR);
  const trackerSkillMd = path.join(SKILLS_OUT_DIR, 'open-items-tracker', 'SKILL.md');
  if (fs.existsSync(trackerSkillMd)) {
    const original = fs.readFileSync(trackerSkillMd, 'utf8');
    fs.writeFileSync(trackerSkillMd, original.trimEnd() + PLUGIN_MCP_GUIDANCE, 'utf8');
  }

  console.log(`Built Antigravity plugin (Sidecar + MCP App) v${PKG.version} -> ${path.relative(ROOT, OUT_ROOT)}`);
}

buildPlugin().catch((err) => {
  console.error(err);
  process.exit(1);
});
