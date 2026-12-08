# Open Items Tracker (Antigravity Plugin)

Interactive backlog, Architecture Decision Record (ADR) register, call/diary Inbox, contextual Provenance Lineage, and 2D Provenance Map manager for `open-items.md` inside Google Antigravity.

## Included Components

1. **Unified MCP App UI (`Open Items`, SEP-1865)**:
   - **Right Side Pane (`aux_pane`)**: Open from `+ -> Open Items` or by asking the agent to call `open_tracker_panel`. Syncs automatically with the active chat workspace, inherits your Antigravity primary theme color (`--color-ring-primary`), and supports one-click `@` context pills.
   - **Left Sidebar (`global`)**: Full-page multi-project dashboard for browsing, validating, and editing backlogs, ADRs, Inbox items, and 2D provenance graphs across workspaces.
   - **Four Symmetric Tabs (`Items`, `Decisions`, `Inbox`, `Map`)**:
     - **Contextual Provenance Lineage Drawer** inline inside any item card (`Sources -> Decisions -> Inbox -> Related & Code`), closable with `Escape` and linked 1-click to `2D Map ↗`.
     - **Interactive 2D Provenance Map (`Map`)**: pure-SVG layered DAG with Focus/Overview modes, `+ siblings`, layer KPI masks, persistent search (mobile/IME-safe), docked Node Inspector, full keyboard navigation, and native mobile multi-touch gestures (1-finger pan with deadzone, 2-finger pinch-to-zoom, smooth `2 -> 1` rebase, double-tap focus/fit, 40px coarse-pointer controls).
     - **In-Panel `Check` Validator**: validates Schema v2 rules, relative links (with relocation hints), and ADR register invariants with 1-click attach to chat.
   - **One-Click `@` Native Context Pills + Optional Comments**:
     - Click `@` on **Items**, **Modules (`##`)**, **Sub-sections (`###`)**, **Decisions (`ADR-NNNN`)**, **ADR sections**, **Inbox rows**, or **2D Map Inspector nodes** to attach a native context pill directly to your next chat message (`updateModelContext`) with typed `oit://` resources and resolved Markdown.
     - Click any chip in the tray to attach an optional review note, or toggle `Pin` to keep the context across multiple turns.
   - **Workspace-Scoped Live Agent Feedback (`<10ms`)**: Live activity banner during active tool runs, `Follow` auto-tab/scroll mode, pulse badges on touched items, and on-demand `Log` drawer filtered to the active workspace.

2. **Lifecycle Hook (`hooks.json` -> `SessionStart` & `PreInvocation`)**:
   - `hooks/workspace-hook.mjs` keeps `state.json` synced to the active conversation workspace and clears non-pinned `@` selections after a chat turn is submitted without duplicating prompt injections.

3. **18 Granular Fail-Fast MCP Tools (`open-items-tracker`)**:
   - **Panel, Context & Validation**: `open_tracker_panel` (`tab`: `items` | `decisions` | `inbox` | `map`, `itemId`, `decisionId`, `graphNodeId`), `get_selected_context`, `get_backlog_status`, `validate_backlog`.
   - **Items**: `list_items`, `get_item`, `create_item`, `update_item`, `archive_item`, `manage_structure`.
   - **Decisions (ADRs)**: `list_decisions`, `get_decision`, `create_decision`, `update_decision`, `supersede_decision` (supports both `global` retirement and `item_override` *Specific beats baseline*).
   - **Inbox**: `list_inbox`, `import_inbox_item`, `link_inbox_item`, `discard_inbox_item`.
   - **Resources (`oit://`)**: `oit://item`, `oit://module`, `oit://subsection`, `oit://decision`, `oit://decision-section`, `oit://inbox`.

4. **Bundled Skills**:
   - `open-items-tracker`
   - `call-analyzer`
   - `decision-diary`
