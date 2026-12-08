# Open Items Tracker (Antigravity Plugin)

Interactive backlog, Architecture Decision Record (ADR) register, and call/diary Inbox manager for `open-items.md` inside Google Antigravity.

## Included Components

1. **Interactive Side Pane (`Open Items`, Sidecar + MCP App)**:
   - Open from `+ -> Extensions -> Open Items` in the right-hand Side Pane, via `[Open Items](sidecar://open-items-tracker/panel/)`, or by asking the agent to call `open_tracker_panel`.
   - Automatically discovers workspaces with `docs/open-items.md`, `docs/releases/open-items.md`, or `open-items.md` and provides an in-header workspace switcher.
   - **Macro, Micro & Element `@` Context + Comments (Implementation Plan style)**:
     - Click `@` on **Modules (`##`)**, **Sub-sections (`###`)**, **Items**, **Decisions (`ADR-NNNN`)**, **ADR internal sections** (`Contesto`, `Decisione`, `Conseguenze`, `Note`, or custom `<h3>`), and **Inbox rows**.
     - Add an optional review comment per selection and click **`+ Aggiungi al contesto`** (or press `Enter`). Selections and comments stay queued passively (`Pronti per la chat`) without triggering premature agent execution, and are injected automatically when you submit your next prompt in chat (with optional `Pin` for multi-turn context).
   - **Real-Time Agent Feedback (`<10ms`)**: Live activity bar, `Follow` auto-tab/scroll mode, and pulse badges on touched or rejected items, ADRs, and Inbox rows as the agent works.

2. **Lifecycle Hook (`hooks.json` -> `PreInvocation`)**:
   - `hooks/inject-context.mjs` attaches queued `@` pieces and comments (`<open_items_selected_context>`) to your next chat turn and clears the Side Pane queue via `activity.jsonl`.

3. **Granular Fail-Fast MCP Tools (`open-items-tracker`)**:
   - **Panel, Context & Validation**: `open_tracker_panel`, `get_selected_context`, `get_backlog_status`, `validate_backlog`.
   - **Items**: `list_items`, `get_item`, `create_item`, `update_item`, `archive_item`, `manage_structure`.
   - **Decisions (ADRs)**: `list_decisions`, `get_decision`, `create_decision`, `update_decision`, `supersede_decision` (supports both `global` retirement and `item_override` *Specific beats baseline*).
   - **Inbox**: `list_inbox`, `import_inbox_item`, `link_inbox_item`, `discard_inbox_item`.
   - **Resources (`oit://`)**: `oit://item`, `oit://module`, `oit://subsection`, `oit://decision`, `oit://decision-section`, `oit://inbox`.

4. **Bundled Skills**:
   - `open-items-tracker`
   - `call-analyzer`
   - `decision-diary`
