# Open Items Tracker

![Coverage](https://img.shields.io/endpoint?url=https://gist.githubusercontent.com/Gnagnom94/4f69766e75314dcf93001617709abcf8/raw/open-items-tracker-coverage.json)

Visualize, edit, validate, and trace your `open-items.md` backlog, ADR decision register, call/diary inbox, and interactive 2D provenance map directly inside **VS Code**, **Cursor**, **Windsurf**, **Antigravity IDE**, and **Google Antigravity** (unified MCP App plugin).

<p align="center">
  <img src="media/screenshots/vscode-items-topbar.png" alt="Open Items Tracker in VS Code Dark+ showing slim sticky topbar, interactive KPI strip, and Schema v2 items" width="820" />
</p>

## Two Native Targets, One Shared Architecture

Open Items Tracker ships both a VS Code-compatible IDE extension and a self-contained Google Antigravity MCP App plugin built from the same Markdown parser, provenance graph engine, and webview UI:

| Target | Where it runs | Highlights |
| --- | --- | --- |
| **IDE Extension (`.vsix`)** | VS Code, Cursor, Windsurf, Antigravity IDE | Activity Bar sidebar, `.md` Custom Editor, dedicated ADR Editor (`decisions/ADR-*.md`), in-panel `Check` validator, Lineage Drawer, 2D Map, Git inline diffs, undoable multi-file transactions, bundled AI skill auto-installer |
| **Antigravity Plugin (MCP App)** | Google Antigravity (`aux_pane` Side Pane + `global` Dashboard) | Unified SEP-1865 MCP App UI, 1-click `@` native chat context pills (`updateModelContext`), 18 granular Fail-Fast MCP tools, `oit://` resources, `<10ms` live agent activity stream & `Follow` mode, workspace-sync lifecycle hook |

Both targets read and write the exact same plain-Markdown files (`open-items.md`, `docs/decisions/ADR-*.md`, `docs/calls/`, `docs/diary/`), with zero proprietary lock-in.

---

## Key Features

### 1. Slim Global Topbar & Symmetric Interactive KPIs

- **Compact sticky topbar**: houses only global actions (workspace/file picker, Undo/Redo, font size `A-` / `A` / `A+`, `Check`, `Raw ↗`), `Last updated`, inline Git diff status pill (`+added ~modified -deleted`), and 4 full-width navigation tabs (`Items`, `Decisions`, `Inbox`, `Map`) with consistent height across views.
- **Interactive KPI strips**: every tab presents clickable KPI cards synchronized with its filters (`Items`: All / Done / Open / Partial / Rework / Future / Archived + Coverage bar and Evidence pills; `Decisions`: All / Accepted / Proposed / Superseded / Rejected / Issues; `Inbox`: Pending / Calls / Diary / Handled; `Map`: Sources / Decisions / Inbox / Items layer toggles).

<details>
<summary><strong>Animated Demo: Stats Dashboard & Evidence Filters</strong></summary>
<br/>
<p align="center">
  <img src="media/demos/stats-dashboard.gif" alt="Stats Dashboard" width="720" />
</p>
</details>

---

### 2. Contextual Provenance Lineage Drawer

Every item row provides a lineage trigger that opens an inline provenance drawer showing the exact chain behind that requirement:

- **Sources**: call minutes, diary entries, and specification documents linked via decisions, inbox rows, or item notes (click to open the file, or jump directly to that source in the 2D Map).
- **Decisions**: governing ADRs and full `supersedes` ancestry, clearly marking superseded ancestors (`replaced -> ADR-XXXX`), `superseded for item` rework links, and missing ADR placeholders.
- **Inbox**: linked (and tentative similar) action items from `docs/calls/` and `docs/diary/`, clickable back to the Inbox tab.
- **Related & Code**: cross-referenced backlog items (`item-ref`) and clickable code/prototype links separated cleanly from source documents.
- **Keyboard & 1-click map jump**: press `Escape` to close the drawer, or click **`2D Map ↗`** to isolate the full chain in the 2D Map tab.

<p align="center">
  <img src="media/screenshots/provenance-lineage-drawer.png" alt="Contextual Provenance Lineage Drawer expanded inside an item in Rework" width="820" />
</p>

<details>
<summary><strong>Animated Demo: Contextual Lineage Drawer &amp; 1-Click 2D Map Jump</strong></summary>
<br/>
<p align="center">
  <img src="media/demos/provenance-lineage.gif" alt="Contextual Provenance Lineage Drawer" width="720" />
</p>
</details>

---

### 3. Interactive 2D Provenance Map (`Map` Tab)

Explore end-to-end traceability (`Sources -> Decisions -> Decisions (v2...) -> Inbox -> Items`) on a pure-SVG layered DAG canvas with zero external runtime dependencies.

<p align="center">
  <img src="media/screenshots/provenance-map-overview.png" alt="2D Interactive Provenance Map in Overview mode with module scope and Node Inspector" width="820" />
</p>

<p align="center">
  <img src="media/screenshots/provenance-map-focus.png" alt="2D Interactive Provenance Map in Focus mode inside VS Code Dark+" width="820" />
</p>

- **Focus (Ego-graph) & Overview modes**: open centered on any item, ADR, source, or inbox entry (with optional `+ siblings` toggle capped at 20 siblings), or browse by Module, `Rework & Issues`, `Decisions chain`, or `All modules`. Large backlogs (`> 30` nodes) open scoped to the first active module by default for immediate readability.
- **Layered DAG layout**: automatic `supersedes` sub-columns (`Decisions -> Decisions (v2)`), barycenter vertical ordering to minimize edge crossings, color-coded Bezier arcs (`governs`, `supersedes`, `rework`, `inbox`, `item-ref`) with upward bowing over skipped columns.
- **Persistent search & layer toggles**: typing in `Find node in map...` updates only the dynamic canvas/header without recreating the input (keeping desktop and mobile IME keyboards alive). Click any KPI card (`Sources`, `Decisions`, `Inbox`, `Items`) to mask/unmask layers.
- **Docked Node Inspector**: click/tap any node to inspect upstream/downstream counts, metadata, and jump directly via `Focus chain`, `Open in Items / Decisions / Inbox / file ↗`, or `@ Chat` (Antigravity).
- **Desktop, Keyboard & Mobile Multi-Touch Controls**:
  - **Mouse / Trackpad**: drag anywhere (even starting on a node, with 5px deadzone) to pan; scroll wheel or trackpad pinch to zoom anchored on cursor; click to inspect, double-click a node to focus its chain, double-click background to zoom/fit; hover highlights the connected chain.
  - **Mobile / Touch**: `touch-action: none` canvas, 1-finger pan with 8px deadzone, 2-finger pinch-to-zoom anchored drift-free on the pinch midpoint, smooth `2 -> 1` finger rebase without coordinate jumps, double-tap to focus or fit, brief touch inertia (disabled under `prefers-reduced-motion: reduce`), non-sticky tap chain highlight, 40px coarse-pointer zoom buttons (`@media (pointer: coarse)`), and adaptive mobile framing (`64%` focus scale / `MIN_SCALE = 0.22` unclipped Fit).
  - **Keyboard**: focus any SVG node via `Tab`; `Enter` / `Space` selects and highlights its chain; `Shift+Enter` focuses its chain; `Escape` clears selection; `+` / `-` / `0` zoom in, zoom out, and fit.
- **Also reachable from**: Command Palette (`Open Items Tracker: Open 2D Provenance Map`), the Lineage Drawer (`2D Map ↗`), Decisions list & detail (`Map ↗`), standalone ADR Editor (`Map ↗`), Inbox rows, and the `open_tracker_panel` MCP tool (`tab: "map"`, `graphNodeId`).

<p align="center">
  <img src="media/screenshots/provenance-map-mobile.png" alt="Mobile touch-first 2D Provenance Map at 390x844 with 40px coarse-pointer zoom controls" width="320" />
</p>

<details>
<summary><strong>Animated Demo: Interactive 2D Provenance Map</strong></summary>
<br/>
<p align="center">
  <img src="media/demos/provenance-map.gif" alt="Interactive 2D Provenance Map" width="720" />
</p>
</details>

---

### 4. In-Panel Schema v2 & ADR Validation (`Check`)

Click **`Check`** in the topbar (available in both the VS Code / Antigravity IDE extension and the Antigravity MCP App) to run the built-in Schema v2 and Decision Register validator directly inside the panel:

- Verifies broken relative links (with automatic relocation suggestions when a file moved), `Impl` items without resolving evidence links, checked non-`Impl` items, items governed only by superseded ADRs, incomplete rework entries (`ADR-old -> ADR-new` and `Oggi: ... -> Target: ...`), duplicate IDs, and orphaned/stale ADRs.
- In VS Code / Antigravity IDE, line numbers in the validation banner are clickable links that jump straight to that line in `open-items.md`.
- In Google Antigravity, you can attach the validation report straight into chat with one click.

<details>
<summary><strong>Animated Demo: In-Panel Schema v2 &amp; ADR Validation (Check)</strong></summary>
<br/>
<p align="center">
  <img src="media/demos/check-validation.gif" alt="In-Panel Check Validation" width="720" />
</p>
</details>

---

### 5. Google Antigravity Plugin (Unified MCP App & 18 Fail-Fast Tools)

<p align="center">
  <img src="media/screenshots/antigravity-aux-pane.png" alt="Antigravity Side Pane (aux_pane) with active @ context pills and Lineage Drawer" width="420" />
</p>

- **Unified MCP App (`ui://open-items-tracker/app.html`)**: serves both the right Side Pane (`aux_pane`, auto-following the active conversation workspace) and the left Sidebar full-page multi-project dashboard (`global`).
- **One-Click `@` Native Context Pills**: click `@` on items, modules (`##`), sub-sections (`###`), ADRs, ADR sections, or Inbox rows to attach native context pills (`updateModelContext`) with `oit://` resources and resolved Markdown directly to your next chat turn. Click any staged chip to add a review comment, or toggle `Pin` to persist across turns.
- **18 Granular Fail-Fast MCP Tools**:
  - **Panel, Context & Validation**: `open_tracker_panel` (`items`, `decisions`, `inbox`, `map`, `graphNodeId`), `get_selected_context`, `get_backlog_status`, `validate_backlog`.
  - **Items**: `list_items`, `get_item`, `create_item`, `update_item`, `archive_item`, `manage_structure`.
  - **Decisions**: `list_decisions`, `get_decision`, `create_decision`, `update_decision`, `supersede_decision` (`global` and `item_override` modes).
  - **Inbox**: `list_inbox`, `import_inbox_item`, `link_inbox_item`, `discard_inbox_item`.
- **Workspace-Scoped Live Agent Feedback (`<10ms`)**: live activity banner during active MCP tool runs, `Follow` mode (auto-switches tab/scrolls to touched items with pulse highlight), and on-demand `Log` drawer.
- **Lifecycle Hook (`hooks/workspace-hook.mjs`)**: keeps workspace context synced on `SessionStart` / `PreInvocation` and clears non-pinned `@` selections cleanly after a turn is submitted.

See [`plugin-src/README.md`](plugin-src/README.md) for full Antigravity plugin details.

---

### 6. Views & IDE Integration

- **Sidebar**: persistent Activity Bar icon; open in one click from any workspace.
- **Custom Editor**: open any `.md` file directly as a visual backlog tab (right-click -> "Reopen Editor With..." -> Open Items Tracker, or click the editor title bar button).
- **ADR Custom Editor**: `decisions/ADR-*.md` files open parsed and editable by default (fields, Markdown sections, governed items, `Map ↗` jump, and `Source ↗` raw view).
- **Action bar button**: "Show Panel" appears automatically in the editor title bar when the active Markdown file contains open-items syntax.
- **Theme-aware & Responsive**: uses pure `--vscode-*` CSS variables in VS Code (light, dark, high-contrast) and adapts seamlessly to Antigravity host tokens (`--color-ring-primary`, `--color-background-*`).

<details>
<summary><strong>Animated Demo: Panel Views & File Loading</strong></summary>
<br/>
<p align="center">
  <img src="media/demos/panel-views.gif" alt="Panel Views" width="720" />
</p>
<p align="center">
  <img src="media/demos/file-loading.gif" alt="File Loading" width="720" />
</p>
</details>

---

### 7. Editing, Git Live Diffs, Sorting, Drag & Drop, Undo/Redo

- **Instant Markdown write-back**: toggle checkboxes, switch status (`Open`, `Partial`, `Rework`, `Future`, `Done`, `Archived`) and evidence (`Impl`, `Proto`, `Spec`, `TBD`), click any text/note/header/context to edit inline, add or delete modules, sub-sections, and items.
- **Drag & Drop**: drag `⋮` handles to reorder items, sub-sections, or modules directly in the file.
- **Live Git Diffs**: inline status pill (`Git: Clean` / `Git: Modified +N ~N -N`), gutter markers, word-level inline diffs inside edited text and notes, deleted-items display, and hybrid Levenshtein + Jaccard fuzzy matching across reordered lines.
- **Multi-File Transactions & Undo/Redo**: `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` undo single edits or entire multi-file transactions (supersede, inbox import, ADR creation) as one atomic step, refusing blind undo if a file changed afterwards.
- **Clickable Markdown Links**: `[text](path#L10-L20)` links in items, notes, lineage drawers, and validation banners open the target file at the exact line range in multi-root or single-root workspaces.

<details>
<summary><strong>Animated Demos: Editing, Git Diff, Sort & Filter, Drag & Drop, Undo/Redo, Font Size</strong></summary>
<br/>
<p align="center"><img src="media/demos/checkbox-toggle.gif" alt="Checkbox Toggle" width="720" /></p>
<p align="center"><img src="media/demos/status-change.gif" alt="Status Change" width="720" /></p>
<p align="center"><img src="media/demos/inline-edit.gif" alt="Inline Edit" width="720" /></p>
<p align="center"><img src="media/demos/add-delete.gif" alt="Add and Delete" width="720" /></p>
<p align="center"><img src="media/demos/git-diff.gif" alt="Git Diff" width="720" /></p>
<p align="center"><img src="media/demos/sort-filter.gif" alt="Sort and Filter" width="720" /></p>
<p align="center"><img src="media/demos/drag-drop.gif" alt="Drag and Drop" width="720" /></p>
<p align="center"><img src="media/demos/undo-redo.gif" alt="Undo Redo" width="720" /></p>
<p align="center"><img src="media/demos/font-size.gif" alt="Font Size" width="720" /></p>
</details>

---

## Schema v2: Provenance, Decisions & Evidence

A plain checklist decays when mockups and shipped features share `[x]`, or when a new decision reverses an earlier one while old items stay checked. Schema v2 (`<!-- open-items-schema: v2 -->`) attaches **provenance** to every item while keeping v1 backlogs 100% supported.

```markdown
<!-- open-items-schema: v2 -->
# Open Items

**Last updated:** 2026-12-08 · **Decision register:** [docs/decisions/](docs/decisions/README.md)

## 📋 Module

- [x] ~~**RF-7.1: NL query**~~ — `Impl` · ADR-0021 · done (2026-09-17). [sql_generator.py](backend/genbi/services/sql_generator.py)
- [ ] **RF-1.1: Member/employee split** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Today: manual flag → Target: computed status (RF-1.28)
- [ ] **RF-1.28: Computed member status** — `Spec` · ADR-0014
- [ ] **RF-3.3: Geofencing** — `TBD` · ADR-0006 · waiting for client answer
- [ ] **RF-3.9: Kiosk tablet with PIN** 🔄 — `Impl` · ADR-0015 · Done: PIN model. Missing: kiosk UI.

## 🗄️ Archive

- [ ] ~~**RF-1.13: Manual lifecycle**~~ ⛔ — `Proto` · ADR-0002 → ADR-0014 · absorbed by RF-1.28
```

| Element | Meaning |
| --- | --- |
| `Impl` / `Proto` / `Spec` / `TBD` | Evidence: implemented in product · prototype only · specified, not built · decision pending |
| `ADR-NNNN` | Governing decision in `docs/decisions/`. `ADR-old → ADR-new` marks a superseded choice |
| ♻️ Rework | Existing work (`Impl` or `Proto`) built under a superseded decision |
| ⛔ Archived / `## 🗄️` module | Obsolete or absorbed; kept for history, excluded from coverage |

Coverage counts **only** `[x]` items backed by `Impl` evidence over tracked items (excluding `Future` and `Archived`).

<details>
<summary><strong>Animated Demos: Schema v2, Decisions Tab, ADR Editor, Supersede, Item Menu, Inbox</strong></summary>
<br/>
<p align="center"><img src="media/demos/evidence-decisions.gif" alt="Evidence and decisions" width="720" /></p>
<p align="center"><img src="media/demos/decisions-tab.gif" alt="Decisions tab" width="720" /></p>
<p align="center"><img src="media/demos/adr-editor.gif" alt="ADR editor" width="720" /></p>
<p align="center"><img src="media/demos/supersede.gif" alt="Supersede" width="720" /></p>
<p align="center"><img src="media/demos/item-menu.gif" alt="Item menu" width="720" /></p>
<p align="center"><img src="media/demos/inbox.gif" alt="Inbox" width="720" /></p>
</details>

---

## Bundled AI Skills

The extension and plugin bundle three MIT-licensed AI agent skills that produce every artifact the panel reads:

| Skill | Version | Produces | Read by |
| --- | --- | --- | --- |
| `open-items-tracker` | 2.1.1 | `docs/open-items.md` and `docs/decisions/ADR-*.md` | Items, Decisions, Map |
| `call-analyzer` | 1.2.0 | Call minutes in `docs/calls/` (`Key Decisions`, `Action Items`) | Inbox, Map |
| `decision-diary` | 1.1.0 | Session diary in `docs/diary/` (`Decisions`, `Open Items`) | Inbox, Map |

On activation in VS Code / Cursor / Windsurf / Antigravity IDE, the extension detects your IDE and offers one-click install/update into `~/.claude/skills/` or `~/.gemini/config/skills/`. Prefixed variants (such as `team-call-analyzer`) are recognized as *covered* without duplicating triggers. Run **Open Items Tracker: AI Skill Status & Install** at any time to manage skills.

<details>
<summary><strong>Animated Demo: AI Skills Installer</strong></summary>
<br/>
<p align="center"><img src="media/demos/ai-skills.gif" alt="AI skills" width="720" /></p>
</details>

---

## Loading a File

| Method | How |
| --- | --- |
| **Auto-discover** | Place the file at `docs/open-items.md` or `docs/releases/open-items.md` (loaded automatically on startup) |
| **Custom Editor** | Right-click any `.md` -> "Reopen Editor With..." -> Open Items Tracker |
| **Action bar** | Click the checklist button in the editor title bar on any open-items `.md` file |
| **Active editor** | Open the file in an editor tab, click `↙` in the sidebar header |
| **File picker** | Click `…` in the sidebar header to browse |
| **OS drag & drop** | Drag the file from your OS file manager onto the sidebar |

---

## Commands

| Command | Description |
| --- | --- |
| `Open Items Tracker: Show Panel` | Open the custom editor panel; replaces the active text tab in-place if the file is open |
| `Open Items Tracker: Open 2D Provenance Map` | Open the backlog directly on the interactive 2D Provenance Map tab |
| `Open Items Tracker: AI Skill Status & Install` | Inspect per-skill status; install, update, or reinstall bundled AI skills |

---

## Settings

Open Settings (`Ctrl+,`) and search for **Open Items Tracker**:

| Setting | Default | Description |
| --- | --- | --- |
| `openItemsTracker.defaultSort` | `manual` | Default sort order: `manual`, `status`, `alpha`, `done-last`, `done-first` |
| `openItemsTracker.collapseByDefault` | `false` | Collapse all module accordions when the panel opens |
| `openItemsTracker.showDoneItems` | `true` | Show / hide completed items |
| `openItemsTracker.showFutureItems` | `true` | Show / hide future-phase items |
| `openItemsTracker.fontSizeSidebar` | `12` | Base font size (px) for the Sidebar panel |
| `openItemsTracker.fontSizeEditor` | `13` | Base font size (px) for the Custom Editor panel |
| `openItemsTracker.gitIntegration` | `true` | Enable real-time Git status and diff visualization |
| `openItemsTracker.gitHighlight` | `true` | Highlight modified, added, and deleted items using Git diff |
| `openItemsTracker.gitShowInlineDiff` | `true` | Show word-level inline text differences inside modified items |
| `openItemsTracker.undoRedoStackSize` | `50` | Maximum number of undo steps retained in history |
| `openItemsTracker.promptSkillInstall` | `true` | Prompt on activation to install or update bundled AI skills |
| `openItemsTracker.skillPathClaudeCode` | _(auto)_ | Override skills folder for VS Code / Cursor / Windsurf (`~/.claude/skills/`) |
| `openItemsTracker.skillPathAntigravity` | _(auto)_ | Override skills folder for Antigravity IDE (`~/.gemini/config/skills/`) |

---

## Development & Testing

```bash
# Type-check, lint, and compile the VS Code extension + webview
npm run check-types
npm run lint
npm run compile

# Build the isolated Google Antigravity MCP App plugin
npm run plugin:build

# Run the full VS Code Extension Host test suite (Electron)
npm test

# Run Playwright browser E2E suite (VS Code strict CSP, Antigravity aux/global, Mobile 390x844 touch)
npm run test:e2e

# Regenerate high-DPI README screenshots
node scripts/generate-screenshots.mjs
```

See [`vsc-extension-quickstart.md`](vsc-extension-quickstart.md), [`PUBLISH-GUIDE.md`](PUBLISH-GUIDE.md), and [`AGENTS.md`](AGENTS.md) for contributor, testing, and release workflows.

## Requirements

- **IDE Extension**: VS Code `1.100.0` or newer, or any compatible fork (Cursor, Windsurf, Antigravity IDE) running engine `>= 1.100.0`.
- **Antigravity Plugin**: Google Antigravity with MCP Apps (SEP-1865) support and Node.js `>= 20`.
