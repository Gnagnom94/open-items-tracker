# Change Log

All notable changes to the "open-items-tracker" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.0.0] - 2026-12-08

### Added

- **Interactive 2D Provenance Map (`Map` 4th tab)**: pure-SVG layered DAG (`src/shared/provenanceGraph.ts`, `src/webview/graphView.ts`) tracing `Sources -> Decisions -> Decisions (v2...) -> Inbox -> Items` plus lateral `item-ref` links and missing-ADR placeholders.
  - Focus (ego-graph) mode with optional `+ siblings` toggle (capped at 20 siblings) and Overview mode scoped by module, `Rework & Issues`, `Decisions chain`, or `All modules` (auto-scoped to the first active module when `nodes > 30`).
  - Automatic `supersedes` sub-columns, barycenter vertical ordering, color-coded Bezier arcs with upward bowing across skipped columns, clickable layer KPI toggles, persistent search input (`updateDynamicOnly`, mobile/IME-safe), and docked Node Inspector with jump actions.
  - Multi-pointer mobile & touch engine (`src/shared/viewportGestures.ts`): `touch-action: none`, 1-finger pan with deadzone (`8px` touch / `5px` mouse) even starting on nodes, 2-finger pinch-to-zoom anchored on midpoint, smooth `2 -> 1` rebase without coordinate jumps, double-tap focus/fit, brief touch inertia gated on `prefers-reduced-motion`, non-sticky tap highlight (`.has-selection-highlight`), 40px coarse-pointer controls (`@media (pointer: coarse)`), adaptive mobile Focus framing (`0.64`) and unclipped `Fit` (`MIN_SCALE = 0.22`).
  - Full keyboard accessibility on SVG nodes (`Enter`/`Space`, `Shift+Enter`, `Escape`, `+`/`-`/`0`), `Escape` to close inline drawers, and `aria-label` / `aria-expanded` across icon-only controls.
- **Contextual Provenance Lineage Drawer (`src/webview/lineageView.ts`)**: inline per-item provenance panel displaying `Sources`, `Decisions` (with `supersedes` ancestry and rework roles), `Inbox`, and `Related & Code`, plus 1-click `2D Map ↗`.
- **In-Panel Schema v2 & ADR Validation (`Check`) in VS Code / Antigravity IDE and Antigravity MCP App**: runs `validateBacklogWorkspace` directly from the topbar and renders `#oitValidationBanner` with clickable line links in VS Code and 1-click chat attachment in Antigravity.
- **`openItemsTracker.openMap` command & standalone ADR Editor `Map ↗` jump**: open the 2D Provenance Map directly from the Command Palette or jump from any `decisions/ADR-*.md` custom editor tab straight to that ADR node in the map.
- **Unified Google Antigravity Plugin (SEP-1865 MCP App)**:
  - Single MCP App (`ui://open-items-tracker/app.html`) serving both right Side Pane (`aux_pane`) and left Sidebar full-page dashboard (`global`), replacing the legacy Sidecar runtime.
  - 1-click `@` native chat context pills (`updateModelContext`) for items, modules, sub-sections, ADRs, ADR sections, and Inbox entries, with optional review comments, `Pin` mode, and turn-boundary cleanup via `hooks/workspace-hook.mjs`.
  - 18 granular Fail-Fast MCP tools (`open_tracker_panel` now supporting `tab: 'map'` and `graphNodeId`, `get_selected_context`, `get_backlog_status`, `validate_backlog`, plus Items, Decisions, and Inbox domains) and `oit://` resources.
  - Workspace-scoped `<10ms` live agent activity bar, `Follow` mode, pulse badges, and on-demand `Log` drawer.
- **Playwright E2E & Screenshot Suite**: added `scripts/e2e-webview.mjs` (VS Code strict CSP, standalone ADR Editor, Antigravity `aux`/`global`, Mobile `390x844` touch gestures) and `scripts/generate-screenshots.mjs` (`media/screenshots/`), plus unit suites `src/test/viewportGestures.test.ts` and expanded `src/test/provenanceGraph.test.ts`.
- **Developer Documentation & Visual Demos**: added `AGENTS.md`, replaced Yeoman boilerplate in `vsc-extension-quickstart.md`, updated `README.md`, `plugin-src/README.md`, and `PUBLISH-GUIDE.md`, generated 6 HiDPI screenshots in `media/screenshots/`, and re-recorded all 22 animated demo GIFs on the 1.0.0 Antigravity IDE UI (including `provenance-lineage.gif`, `provenance-map.gif`, and `check-validation.gif`).
- **Release Automation for Dual Targets**: `.github/workflows/publish.yml` now also builds and attaches `open-items-tracker-antigravity-plugin-<version>.zip` alongside the `.vsix` on GitHub Releases, and `.github/workflows/ci.yml` type-checks and builds the Antigravity plugin on every push/PR.

### Changed

- **Slim Global Sticky Topbar & Symmetric KPI Strips**: moved item-specific metrics/filters into `#tabItems`, replaced the bulky Git panel with an inline status pill (`.git-inline-pill`), widened tabs to full width across all four views, and aligned clickable KPI strips across `Items`, `Decisions`, `Inbox`, and `Map`.
- **Single-pass O(V + E) Subgraph Extraction**: replaced repeated `extractLineage` calls in Overview mode with multi-source BFS (`collectMultiSourceReachable`) and combined layer counting (`extractSubgraphWithCounts`).
- **Workspace-Scoped Map Persistence & Cleanup**: scoped persisted `graphState` to `graphBacklogKey` to reset stale map focus/scope when switching workspaces or files, sanitized stale focus/selection IDs, and added `unmountGraphView()` to disconnect `ResizeObserver` and cancel inertia RAF on re-renders.
- **Multi-root relative link resolution**: `WebviewHost.openLinkTarget()` now resolves relative links against the backlog's owning workspace root (falling back to the backlog directory) instead of only `workspaceFolders[0]`.

### Fixed

- Fixed `@` chat context key mismatch for backlog items without a formal numeric ID suffix (such as `FR-API-003-OLD`) by aligning `nodeContextKey()` with `itemNodeId()`.
- Fixed mobile virtual keyboard / IME dismissal during map search by keeping `.graph-search-input` mounted across dynamic updates.
- Fixed touch hover-dimming lockup by gating `.has-hover` to non-touch pointers and separating `:hover` under `@media (hover: hover)`.
- Fixed Windows CRLF (`\r\n`) ADR parsing and section/field updates in `src/decisions.ts` (preserving original line endings on write).
- Fixed HTML5 carriage-return normalization on Windows CRLF un-ID'd item attributes (`data-node-id`, `data-ctx-key`) by escaping `\r` as `&#13;` in `src/webview/dom.ts`.
- Fixed `Error: Webview is disposed` rejections in `CustomEditorHost` when a custom editor tab closes while an async render is in flight.

## [0.7.0] - 2026-09-18

### Added

- **Parsed, editable decisions.** Clicking an ADR — a chip on an item, an id in the register, a *replaces* / *replaced by* link — opens the decision in the panel instead of its raw file: status, title, date, source, *replaces* and scope change as controls; *Contesto*, *Decisione*, *Conseguenze*, *Note* rendered as markdown and edited in place (<kbd>Ctrl</kbd>+<kbd>Enter</kbd> saves); governed items clickable back to the backlog.
- **ADR editor**: `decisions/ADR-*.md` open in a dedicated custom editor by default (`openItemsTracker.decisionEditor`), with the same view; edits go through the TextDocument (native undo/save). "Reopen Editor With… → Text Editor" still shows the markdown.
- **Decisions tab list** with status filter, text search and "with issues" filter; **+ New decision** opens the new decision ready to fill in.
- **Supersede with a new decision** in one step (title typed in the Supersede form), plus an optional rework delta applied to the ticked items.
- **Item ⋯ menu** (v2 backlogs): link a decision, create a decision for the item, mark rework from one of its decisions to another.
- **Inbox**: *Link* an action item to an existing item (one click on the similarity hint, or pick any item) and *Discard* it (`→ —` in the source); destination can be a module or a sub-section, with the next free id suggested; source links open at the exact line; filters by calls/diary, search, *show handled*.
- **Transactions** (`src/transaction.ts`, `src/registerActions.ts`): every multi-file action is committed as one unit and undone as one — Ctrl+Z in the panel or *Undo* in the notification restores all files and deletes files the action created; an action whose files changed afterwards is never undone blindly.
- **Workspace-aware writes** (`src/workspaceStore.ts`): files open in an editor are written through the document and saved, never overwritten on disk; unsaved changes in other files trigger a confirmation first.
- **Auto-refresh** on changes to the decision folder, `docs/calls/**` and `docs/diary/**`, debounced (one render per action).
- **`openItemsTracker.revealItem`** command: opens the backlog in the Open Items editor and focuses an item.
- **Generated index refreshed on save** of any ADR, when the folder's `README.md` is a generated one; a hand-written README is never touched.
- `src/webview/dom.ts`, `decisionView.ts`, `inboxView.ts`: the decision and inbox views are separate modules; `webviewMain.ts` orchestrates.
- **Companion skills bundled**: `call-analyzer` (call minutes) and `decision-diary` (session diary) ship next to `open-items-tracker`, as generic variants. Both write the sections the Inbox reads and preserve the `→ RF-x` / `→ —` back-references.
- **Multi-skill installer**: the activation prompt and **AI Skill Status & Install** handle the three skills side by side in the agent's skills folder, with a per-skill state (up to date, update available, not installed, covered). A skill already installed under a prefixed name (e.g. `team-call-analyzer`) counts as *covered* and is not duplicated.
- 50 new tests (`transaction`, `decisionSections`, `registerActions`, `workspaceStore`, `skillInstaller`, host flows); 462 total, 100% statements/branches/functions/lines.

### Changed

- The register index no longer has an *Items* column: it depends only on the ADR files, so backlog edits cannot make it stale.
- `withDecisionFields` also updates title (and the `# ADR — Title` heading), date, source, scope change and the whole `supersedes` list; `withDecisionSection` / `parseSections` read and write body sections.
- Bundled skill updated to 2.1.1 (three outcomes for action items, index without *Items*).
- **Supersede asks for confirmation**: the replacing decision has no default any more, and the first click shows a summary (which decision replaces which, how many items become rework) — plus a warning when the replacing decision is older than the one it replaces; a second click confirms. Changing any field disarms it.
- `skillPathClaudeCode` / `skillPathAntigravity` now name the skills **folder** (default `~/.claude/skills/`, `~/.gemini/config/skills/`); a path ending in `/open-items-tracker`, as in earlier versions, still works — its parent folder is used.
- **Bundled skills carry author, version, changelog and license**: `metadata.author` / `metadata.version` in the `SKILL.md` frontmatter, `license: MIT`, plus `CHANGELOG.md` and `LICENSE.txt` in each skill folder (open-items-tracker 2.1.1, call-analyzer 1.2.0, decision-diary 1.1.0). They are regenerated by `npm run sync-skills` (`scripts/sync-skills.js`), which stops if a CHANGELOG and its SKILL.md disagree on the version or if a source-specific name is left.
- **AI Skill Status & Install** shows each skill's version, and `installed → bundled` versions when an update is available.
- **README demos re-recorded** on a schema v2 demo project (backlog, decision register, call minutes, diary), plus seven new ones: evidence and decisions, Decisions tab, ADR editor, supersede with undo, item ⋯ menu, Inbox, AI skills.
- **Demo recording drives the real UI** (`src/webview/demo.ts`): a visible pointer moves to each control and clicks, types, picks or drags, with a caption per step — instead of rewriting the file behind the view. Every scenario starts from the committed demo workspace. The demo window is kept on top while recording, and a scenario refuses to record if anything covers it, so the desktop around it is never captured.

### Fixed

- On Windows, a document open in VS Code was not recognised as open (drive letter reported as `c:` by VS Code, `C:` by Node), so an action could write to disk under unsaved edits. Paths are now compared case-insensitively on Windows.
- An editor re-applying its own line endings (CRLF) after an action no longer makes the action look "changed since" and blocks its undo.
- Jumping to an item (from a decision, the inbox or an ADR editor) left it hidden: the scroll ran before the Items tab was laid out, and centring ignored the sticky header (stats, filters, tabs). The item is now centred in the visible area below the header.
- The package no longer ships `out/` (compiled tests); the extension runs from `dist/`.
- The bundled `call-analyzer` heading read "Call Analyzer (call-analyzer)".
- The installer shows paths under the home folder as `~` (prompt, status list, notifications).
- The repository's own example register (`docs/decisions/`), damaged by a one-click supersede: ADR-0003 and ADR-0005 accepted again, `supersedes` restored, index regenerated; example backlog notes aligned with the Done/Missing convention.

## [0.6.0] - 2026-09-17

### Added

- **Decisions tab — the decision register inside the panel.** Reads one ADR per file from `decisions/` next to the backlog (or `docs/decisions/`): status, date, source, `supersedes`, and the derived links — what supersedes it, which backlog items it governs, which items left it behind. Register inconsistencies are shown per decision (superseded with nothing superseding it, accepted while superseded, superseded but still governing items, references to missing decisions).
- **Supersede in one action**: marks the old decision superseded, records `supersedes` on the new one, regenerates the index, and rewrites the *selected* governed items as ♻️ rework with `ADR-old → ADR-new`. Unselected items are untouched — partial overlaps stay a human decision.
- **Create a decision** from the Decisions tab or from an item, with the next free id, a slugged file name and the item wired to it.
- **Clickable ADR chips**: open the decision file; the tooltip shows title, status and date; unknown references are flagged.
- **Inbox tab**: action items parsed from the `Action Items` tables of `docs/calls/` and the `## Open Items` lists of `docs/diary/`, with source, owner, priority, due date and a similarity hint against existing items. Importing creates the backlog item (suggested id, link back to the source) and writes a `→ <ID>` back-reference into the source line, so nothing is imported twice.
- **Generated register index**: `README.md` in the decisions folder is rewritten after every change — byte-identical to the one the skill's `check_open_items.py --write-index` produces.
- `src/decisions.ts` and `src/inbox.ts` (pure, VS Code-free modules), `addDetailedItem`, `setItemDecisions` and `markItemRework` transforms, and the `openDecision`, `createDecision`, `supersedeDecision`, `setItemDecisions`, `markRework`, `importInboxEntry` messages.
- 45 new tests (`decisions.test.ts`, `inbox.test.ts`, `registerHost.test.ts`); 412 total, 100% statements/branches/functions/lines.

### Changed

- **Bundled skill updated to 2.1**: slimmer ADR format (only `supersedes` is written by hand), action-item ingestion with back-references, and `--write-index`.
- Item stats and filters are hidden outside the Items tab; the active tab is remembered.
- Archived items no longer count as governed by a decision.

## [0.5.0] - 2026-09-17

### Added

- **Schema v2 support** (`<!-- open-items-schema: v2 -->`), matching the `open-items-tracker` skill 2.0: every item can carry an evidence tag (`Impl` / `Proto` / `Spec` / `TBD`), governing decision references (`ADR-NNNN`, `ADR-old → ADR-new`), and the lifecycle markers ♻️ rework and ⛔ archived. v1 files render and edit exactly as before.
- **`src/itemLine.ts`**: pure parse/format model for v2 lines, shared by the parser and the line transforms.
- **Product-only coverage for v2**: *Implemented* = `[x]` with `Impl` evidence, over items that are neither future nor archived. Stats cards: Tracked, Implemented, Partial, Rework, Open, Future, Coverage. Module mini-bars and the panel title use the same rule.
- **Evidence filter bar** (Impl / Proto / Spec / TBD / No tag) combined with status filters, which gain *Rework* and *Archived*.
- **Per-item v2 UI**: evidence selector, *Rework* and *Archived* status options, ADR chips (changed decisions shown as struck old → new), ⚠ badge with line-level issues (checked without `Impl`, missing evidence tag in a v2 file, checked partial/rework, rework without a decision change).
- **Archive module**: a `## ` heading containing 🗄️ is parsed as the archive — its items are `archived` even without ⛔; rendered collapsed and dimmed.
- **`changeItemEvidence` transform** and `changeEvidence` webview message.
- **`ParsedDocument.schemaVersion`** and extended `stats` (`rework`, `archived`, `counted`, `completed`, `pct`, `evidence`, `issues`); `OpenItem` gains optional `id`, `evidence`, `adrRefs`, `issues`.
- **Workspace auto-discovery** also looks for `docs/releases/open-items.md`.
- **Bundled skill updated to 2.0**: decision register, evidence model, `reconcile` / `check` modes, `references/` and the `scripts/check_open_items.py` validator (same coverage rules as the panel).
- 33 new tests (`schemaV2.test.ts`, host `changeEvidence`); 367 total, 100% statements/branches/functions/lines.

### Changed

- **Line transforms preserve v2 metadata**: toggle, status change, text and note edits rewrite v2 lines in canonical form instead of rebuilding them from text + note (which would drop evidence and ADR references). Checking an item sets `Impl`; setting non-`Impl` evidence on a checked item unchecks it. New items added to a v2 file get `Spec` evidence.
- **Last-updated detection** also recognises `**Last updated:** YYYY-MM-DD` and `**Ultimo aggiornamento:** YYYY-MM-DD`.

### Fixed

- **Git diff matched dotted ids incorrectly**: `RF-1.1`, `RF-1.10` and `RF-1.2` were all reduced to `rf-1`, so items could be paired with the wrong HEAD item. Ids now keep their dotted suffix.
- **Git diff ignored metadata-only changes**: an evidence or ADR change now marks the item as modified.

## [0.4.2] - 2026-06-08

### Added

- **100% coverage on all metrics**: statements 2330/2330, branches 792/792, functions 152/152, lines 100% — 334 tests total.
- **Coverage post-processor** (`scripts/dedup-coverage.mjs`): fixes the known c8/V8 bug where coverage merged from two processes (Extension Host + test runner) creates phantom duplicate function entries with count=0. Removes module wrappers, class body initializers, and merges exact/near-duplicate entries by taking the max count.
- **`npm run coverage`** script: integrated pipeline that runs tests with coverage reporters (JSON + text) and then deduplicates the output in one command.
- **SidebarProvider lifecycle test**: exercises `resolveWebviewView` with a mock `WebviewView`, covering `getWebview()` and `setHtml()`.
- **Git clean file test**: uses `.gitignore` (always committed, never modified by tests) to cover the `statusOutput` falsy branch in `gitManager.ts`.
- **Panel no-editor test**: closes all editors before `createOrShow` to exercise the `activeTextEditor === undefined` path.
- **Parser edge-case tests**: non-standard checkbox formats and emoji-only note reduction.
- **fileTransforms edge-case tests**: bold-match null with dash, emoji-only note cleanup, done-item dash fallback, header regex fallback.
- **gitDiff edge-case tests**: subsection diff where `headMod` is undefined, Jaccard empty word arrays, fuzzy match identical items.

### Changed

- **Documented `c8 ignore` annotations**: all `c8 ignore` comments now include a justification explaining why the branch is unreachable through the public API (defensive guards in private helpers, VS Code test host limitations, IDE-dependent runtime branches).

## [0.4.1] - 2026-06-07

### Added

- **README demo GIFs**: 12 animated GIFs showcasing every feature — stats dashboard (hero), panel views, file loading, checkbox toggle, status change, inline edit, add/delete, sort & filter, font size, drag & drop, git diff, and undo/redo. Each GIF uses a collapsible `<details>` block for progressive disclosure.
- **Demo recording infrastructure**: automated GIF recording pipeline via `npm run record-demos` — launches the extension in a temporary workspace, records screen capture with `ffmpeg`, and generates optimized two-pass palette GIFs. Supports scenario filtering (`npm run record-demos -- sort-filter inline-edit`).
- **Demo mode defense-in-depth**: three independent gates ensure demo code is completely inert in production:
  1. `_demoMessage` command only registered when `DEMO_OUTPUT_DIR` env var is set (extension host)
  2. `demoMode` flag propagated through `__INIT_DATA__` only when env var is set (HTML template)
  3. Demo event listener only attached when `initData.demoMode === true` (webview JS)

### Changed

- **`.vscodeignore`**: excluded `scripts/**` and `media/demos/**` from the VSIX package to avoid shipping ~13 MB of dev tooling and GIF assets.
- **`.vscode-test.mjs`**: test glob narrowed from `out/test/**/*.test.js` to `out/test/*.test.js` to exclude the demo test suite from the normal test runner.
- **`tsconfig.json`**: documented the reason for `skipLibCheck: true` (upstream `lru-cache` ships broken `.d.ts` files).
- **`customEditorProvider.ts`**: added safety documentation on `_lastHost` singleton (demo-only, not safe for multi-instance use).

### Fixed

- **`webviewMain.ts`**: replaced `var` with `const`/`let` in demo handlers for proper block scoping inside `switch` cases.
- **`webviewMain.ts`**: scoped inline-edit textarea query to the clicked element's parent (`.item`, `.module-card`, or `.sub-section`) to avoid targeting stale textareas from previous edits.

## [0.4.0] - 2026-06-07

### Added

- **100% test coverage**: 314 unit and integration tests across 12+ suites covering parser, transforms, editors, store, undo/redo, git integration, settings, skill installer, webview host, and extension activation.
- **CI pipeline**: GitHub Actions workflow (`.github/workflows/ci.yml`) runs tests with coverage on every push to `main` and on pull requests; auto-updates a dynamic coverage badge in the README via Gist endpoint.
- **Coverage badge**: dynamic shields.io badge in the README reflecting real-time statement coverage from CI.
- **Modified file test**: `getGitState` test for tracked files with local modifications, exercising the `modified` status path.

### Changed

- **`gitManager.ts` simplified**: removed dead `??` status branch (tracked files can never be untracked) and collapsed the status assignment to a single ternary. Removed the always-true `status !== 'untracked'` guard. Type narrowed from `'clean' | 'modified' | 'untracked'` to `'clean' | 'modified'`.
- **`undoRedoManager.ts` simplified**: removed dead defensive guard `if (!undoStacks.has())` in `redo()` — the undo stack always exists when redo entries exist.
- **`gitDiff.ts` simplified**: removed `try/catch` wrapper around `parseDocument` — the parser is a pure function that never throws.
- **`fileTransforms.ts` simplified**: removed dead `while` loops in `deleteModule` and `deleteSubSection` — `nextModuleIdx`/`nextSectionIdx` already include trailing blank lines in the splice range.

## [0.3.0] - 2026-06-07

### Added

- **Custom Editor integration**: the extension now registers as a custom editor for `.md` files, allowing the Open Items panel to open directly as an editor tab via "Reopen With…" or the action bar button.
- **Content-based action bar button**: a "Show Panel" button appears in the editor title bar only when the active markdown file contains open-items syntax (`## ` headers + `[ ]`/`[x]` checkboxes).
- **Font size controls**: three new buttons (A−, A, A+) in the toolbar to decrease, reset, and increase the panel font size. The setting persists across sessions.
- **Separate font size settings**: sidebar and custom editor have independent font size settings (`fontSizeSidebar` default 12px, `fontSizeEditor` default 13px).
- **Responsive sidebar layout**: comprehensive CSS rules for narrow widths — stats grid wraps into rows, header stacks vertically, filters/controls compact, items and modules reduce padding.

### Changed

- **Tab replacement UX**: clicking "Show Panel" on an active markdown file now replaces the text editor tab in-place using `tabGroups.close()` + `vscode.openWith` + `moveActiveEditor`, preserving tab position.
- **"Use Active Editor" with custom editor support**: the sidebar button now detects files open in custom editors via the `TabGroups` API (fallback when `activeTextEditor` is undefined).
- **Updated button icons**: Use Active Editor → `↙`, Choose File → `…`, Clear → `🗑`, Open File → `Raw ↗`.
- **Stats cards layout**: switched from flexbox to CSS Grid (`auto-fit`) for natural wrapping at any width without clipping.
- **Button overflow fix**: `white-space: nowrap` on secondary buttons prevents icon line-break; `flex-wrap` on header actions prevents clipping in narrow sidebars.

### Fixed

- **Extension activation**: added `onLanguage:markdown` activation event so the context key and action bar button are available immediately when opening any markdown file.
- **Custom editor toolbar**: file-selection buttons (Use Active, Choose File, Clear) and drop overlay are hidden when the panel is bound to a fixed file (custom editor mode).

## [0.2.1] - 2026-06-07

### Changed

- **Renderer split**: monolithic `renderer.ts` (1637 lines) decomposed into five focused modules under `src/webview/` — `gitDiff.ts`, `htmlTemplates.ts`, `webviewMain.ts`, `webviewStyles.ts`, and a barrel `index.ts`.
- **Webview TypeScript entrypoint**: webview client JavaScript (previously an inline template literal) is now a typed TypeScript file bundled by esbuild with `platform: 'browser'` → `dist/webview.js`.
- **External CSS**: webview styles extracted from an inline string to a standalone `media/webview.css` file loaded via `<link>`.
- **Panel/Sidebar deduplication**: shared logic (~120 lines duplicated between `panel.ts` and `sidebarProvider.ts`) extracted into an abstract `WebviewHost` base class; `panel.ts` reduced by 79%, `sidebarProvider.ts` by 80%.
- **Shared types**: common TypeScript interfaces moved to `src/shared/types.ts`, imported by both the extension host (Node) and webview client (browser).
- **Dual esbuild build**: `esbuild.js` now builds two entrypoints in parallel — extension (Node/CJS) and webview (browser/IIFE).

## [0.2.0] - 2026-06-07

### Added

- **Clickable markdown links**: `[text](path)` links in item text and notes are now rendered as clickable, themed links that open the target file in the editor.
- **Line-range navigation**: links with `#L10-L20` fragments open the file and jump to the specified line range with selection.
- **Legacy `file:///` URI support**: absolute `file:///` URIs from older backlog files are handled as clickable links alongside relative paths.
- **Hover tooltips on links**: hovering a link shows the full target path and line range.
- **Resizable textarea for inline editing**: inline edit now uses a `<textarea>` with soft-wrapping, auto-sizing (`field-sizing: content`), and vertical drag-to-resize.
- **Skill update detection**: the installer now compares installed vs. bundled skill content on startup; if they differ, it prompts to update. The status dialog shows ⚠️ "Update available" when the skill is outdated.
- **Recursive skill install**: the installer now copies the entire skill folder (including `references/`, `scripts/`, etc.) instead of just `SKILL.md`, making it future-proof for richer skill structures.

### Changed

- **Inline editing preserves link syntax**: editing a note or item text now shows raw markdown `[text](path)` syntax in the input; saving/canceling restores rendered clickable links.
- **Skill updated for relative paths**: the bundled `SKILL.md` now instructs the AI agent to use relative paths from the project root (e.g., `[guest.py](backend/models/guest.py#L5-L24)`) instead of absolute `file:///` URIs.

### Fixed

- **Missing file warning**: clicking a link whose target file no longer exists shows a VS Code warning notification instead of failing silently.

## [0.1.1] - 2026-06-07

### Changed

- **Sticky topbar**: header, stats dashboard, progress bar, Git status panel, and search/filter controls now stay pinned at the top while scrolling, with a frosted-glass blur effect and subtle drop shadow when scrolled.
- **Premium stats cards**: stat counters restyled as individual dashboard cards with accent-colored top borders, tinted backgrounds, and hover lift animations.
- **Progress bar**: upgraded with a gradient fill and a soft glow shadow matching the completion color.
- **Module cards**: added hover border highlight and elevated shadow on mouse-over for a more tactile feel.
- **Item rows**: added subtle background highlight on hover.
- **Buttons & controls**: unified icon buttons to consistent 28×28 boxes with smooth hover translations; search input and sort dropdown now show a focus ring glow; filter pills gain a slight lift on hover and a drop shadow when active.
- **Status badges**: added scale and brightness micro-animation on hover.
- **Add buttons**: rounded corners, background tint on hover, and slight lift animation.

## [0.1.0] - 2026-06-05

### Added

- **AI Skill auto-install**: on first activation the extension detects the running IDE and prompts to copy the bundled `SKILL.md` to the correct path for the AI coding assistant (Claude Code, Antigravity).
- **IDE detection**: distinguishes VS Code, Cursor, Windsurf, and Antigravity IDE via `vscode.env.appName`; Cursor and Windsurf share the Claude Code path (`~/.claude/skills/`), Antigravity uses `~/.gemini/config/skills/`.
- **Cross-platform path handling**: `os.homedir()` + `path.join()` produce correct paths on Windows, macOS, and Linux for all supported IDEs.
- **AI Skill Status & Install command** (`openItemsTracker.skillStatus`): QuickPick dialog showing install status, path, and actions — Install, Reinstall, Open Folder, Re-enable prompt. Accessible from the Command Palette, the sidebar toolbar icon, and the 🧩 button in the panel header and empty-state screen.
- **Warning for unverified Antigravity path**: shown in both the startup prompt and the QuickPick when using the default path without a user override; clicking the warning item opens the relevant setting directly.
- New settings: `openItemsTracker.promptSkillInstall`, `openItemsTracker.skillPathClaudeCode`, `openItemsTracker.skillPathAntigravity`.

### Changed

- Skill install prompt now fires 2 seconds after activation to avoid colliding with other IDE startup notifications.
- Startup prompt uses file-existence check instead of a globalState flag as the primary gate; the flag (`skillDontAsk`) is set only when the user explicitly chooses "Don't Ask Again".
- "Open Folder" in the skill status dialog uses `vscode.env.openExternal` (cross-platform) instead of `revealFileInOS` (file-only, Windows-biased).

## [0.0.8] - 2026-06-04

### Fixed

- Item drag-and-drop reorder broken after handle-based dragging refactor: the `dragover` handler was filtering drop targets with `[draggable="true"]`, but only the source item had that attribute, so the browser blocked every drop.

## [0.0.7] - 2026-06-04

### Changed

- Inline text editing is now triggered by a single click.
- Double-clicking inside an active text input editor now allows selecting individual words instead of resetting the edit.
- Drag-and-drop handles for modules, sub-sections, and items are now larger, easier to target, and styled with subtle idle opacity rising on hover.

## [0.0.6] - 2026-06-04

### Added

- Git status visualization with visual gutter borders and background opacity highlights.
- Word-level inline diffing (red/green insertions/deletions) for modified tasks and descriptive notes.
- Undo/redo capabilities via keyboard shortcuts (`Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+Y`) and stack history.
- Dropdown select badges for interactive status transitions (Open, Partial, Future, Done) with emoji synchronization.
- Hybrid fuzzy item matching using Jaccard word-level similarity and Levenshtein distance to correctly pair reordered and edited tasks.
- Precise diffing for descriptive notes, including word highlights and note deletion rendering.

## [0.0.5] - 2026-06-02

### Changed

- Added Antigravity IDE as explicitly supported editor in README and package description

## [0.0.4] - 2026-06-02

### Changed

- Updated README with full feature documentation and settings reference
- Updated package description and keywords

## [0.0.3] - 2026-06-02

### Added

- Full CRUD for modules, sub-sections, and items: inline `+ Add` buttons and hover `×` delete buttons
- Drag-to-reorder modules and sub-sections via dedicated `⋮` handles
- Inline double-click editing for item text, item notes, module/sub-section headers, and module context description
- Sort strategies: as-in-file, by status, alphabetical, done-last, done-first (persisted across re-renders)
- VS Code settings: `defaultSort`, `collapseByDefault`, `showDoneItems`, `showFutureItems`
- File picker, active-editor shortcut, and OS drag-and-drop for loading `open-items.md`
- Clear button to reset the tracked file
- Light/dark icon variants for the panel tab

### Fixed

- Empty modules hidden by filter (`Array.some` on empty array returned `false`)
- Accordion collapse broken by CSP blocking inline `onclick` handlers; replaced with event delegation
- Panel tab icon appearing black on dark themes

## [0.0.2] - 2026-06-02

### Changed

- Reorganized AI agent skill folder to adhere to the standard structure (`skills/open-items-tracker/SKILL.md`)
- Clarified instructions in README on how to use the skill to generate the backlog

## [0.0.1] - 2026-06-02

### Added

- Initial release of Open Items Tracker
- Two-way checkbox synchronization with `open-items.md`
- Sidebar and Panel views
- Progress bars and status filters
