// Build script for the isolated Antigravity App plugin target.
// Produces a self-contained bundle in dist/plugin/open-items-tracker/ containing:
// 1. mcp/server.mjs + mcp/app.html -> 18 granular Fail-Fast MCP tools + SEP-1865 MCP App UI
//    (single unified UI for both the right Side Pane aux_pane and the left Sidebar global dashboard)
// 2. hooks/workspace-hook.mjs -> SessionStart & PreInvocation workspace sync + post-turn @ reset

const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const OUT_ROOT = path.join(ROOT, 'dist', 'plugin', 'open-items-tracker');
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

const PLUGIN_MCP_GUIDANCE = `

---

## Antigravity Plugin Integration (Granular MCP Tools, Fail-Fast Guardrails & Live MCP App)

When running inside Google Antigravity with the **Open Items Tracker** plugin enabled:

1. **Always use the granular MCP tools** (server \`open-items-tracker_open-items-tracker\`) rather than raw text edits whenever inspecting or mutating \`open-items.md\`, \`docs/decisions/ADR-*.md\`, or \`docs/calls/\` / \`docs/diary/\` Inbox entries. Every tool enforces Schema v2 and Decision Register invariants (Fail-Fast) and streams real-time visual feedback (\`<10ms\`) to the user's open **Open Items** panel:
   - **Panel & Diagnostics**:
     - \`open_tracker_panel\`: open or focus the interactive Open Items panel in the Side Pane on a specific \`tab\` (\`items\`, \`decisions\`, \`inbox\`, \`map\`), \`itemId\`, \`decisionId\`, or \`graphNodeId\` (2D Provenance Map).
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
2. **User \`@\` Selections & Native Chat Context Pills**: When the user clicks \`@\` on items, modules, sub-sections (\`###\`), ADRs, ADR sections, or Inbox rows in the Open Items Side Pane, the MCP App attaches a native context pill with resolved Markdown and \`oit://\` resource links directly to the user's next message (and you can also inspect live staged selections on demand via \`get_selected_context\`).
`;

async function buildPlugin() {
  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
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

    // 2. Shared Webview UI bundle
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

    // 3. MCP Stdio server + resource host (ESM Node)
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

    // 4. SessionStart & PreInvocation lifecycle hook (workspace sync + post-turn @ reset)
    esbuild.build({
      entryPoints: [path.join(ROOT, 'plugin-src', 'workspace-hook.ts')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      minify: production,
      sourcemap: false,
      outfile: path.join(HOOKS_DIR, 'workspace-hook.mjs'),
      logLevel: 'warning',
    }),
  ]);

  const themeCss = fs.readFileSync(path.join(ROOT, 'media', 'antigravity-theme.css'), 'utf8');
  const webviewCss = fs.readFileSync(path.join(ROOT, 'media', 'webview.css'), 'utf8');
  const clientJs = mcpClientBundle.outputFiles[0].text;
  const webviewJs = webviewBundle.outputFiles[0].text;

  // Write single-file MCP App HTML (ui://open-items-tracker/app.html)
  const appHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Open Items</title>
  <style>${escapeInlineStyle(webviewCss)}\n${escapeInlineStyle(themeCss)}</style>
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
    description: 'Visualize, edit, and reconcile open-items.md backlogs, ADR decision registers, call/diary inboxes, and interactive 2D provenance graphs in Antigravity with a live Side Pane UI, granular Fail-Fast MCP tools, and bundled skills.',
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
      'Open the 2D Provenance Map to inspect how call minutes, ADRs, and inbox items trace into the backlog',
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
    'open-items-workspace-sync': {
      SessionStart: [
        {
          type: 'command',
          command: 'node hooks/workspace-hook.mjs',
          timeout: 5,
        },
      ],
      PreInvocation: [
        {
          type: 'command',
          command: 'node hooks/workspace-hook.mjs',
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

  console.log(`Built Antigravity plugin (Unified MCP App) v${PKG.version} -> ${path.relative(ROOT, OUT_ROOT)}`);
}

buildPlugin().catch((err) => {
  console.error(err);
  process.exit(1);
});
