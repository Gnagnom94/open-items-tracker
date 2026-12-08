# Antigravity MCP App Unification, Native Chat Context, and Topbar UX Redesign

**Date:** 2026-12-08 12:22
**Author:** Gnagnom94
**Repository:** open-items-tracker-vscode-extension

## Summary

Unified the Antigravity Open Items plugin onto a single MCP App serving both the right-hand Side Pane (`aux`) and the global sidebar view (`global`), removing the duplicate Sidecar UI and legacy prompt-injection hook. Fixed native `@` chat context pills (1-click toggle, clean hover preview, mid-turn persistence across tool loops) and redesigned the webview topbar and tab overview strips to eliminate vertical tab jumps, duplicate KPI counters, and cramped layout margins.

## Decisions

### Single Unified MCP App Instead of Sidecar + MCP App

**Choice:** Remove the Sidecar runtime (`sidecar-main.ts`, `sidecar-client.ts`, `sidecar-sdk.d.ts`) and keep a single Antigravity MCP App (`open_tracker_panel`) with both `aux_pane` and `global` surfaces.
**Alternatives considered:** Keep both Sidecar and MCP App under different titles; drop the `global` dashboard view.
**Rationale:** Registering both a Sidecar and an MCP App under the same plugin produced two duplicate `Open Items` entries with divergent layouts and styling. Only MCP Apps expose `app.updateModelContext()` for native chat context pills, and a single bundle handles both `aux` (chat-connected side pane) and `global` (full-page backlog dashboard) cleanly by gating chat controls on `capabilities.updateModelContext`.
**Impact:** Simplified build pipeline in [build-plugin.js](scripts/build-plugin.js), removed `sidecars/` from the installed plugin, and unified theming/CSS maintenance across surfaces.

### Native 1-Click `@` Context Pills with Separated Hover Preview and Agent Payload

**Choice:** Send one `type: 'text'` content block per selected entity via `app.updateModelContext()`, formatted by `formatPieceForModelContext()` with a clean plain-text card at the top (rendered by Antigravity's hover popover) and full structured `AGENT CONTEXT DATA` below `---`. Replace `inject-context.ts` with `workspace-hook.ts` returning `{}`.
**Alternatives considered:** Keep `[textBlock, resourceLink]` pairs; keep `PreInvocation` prompt injection via hook stdout.
**Rationale:** Antigravity renders one composer pill per `content[]` entry (causing duplicate pills when sending both text and `resource_link`) and renders the top ~10 lines of a text block as plain text on hover (making raw Markdown and 600-character URL-encoded `oit://` URIs unreadable). Returning `{}` from the hook avoids duplicate prompt injection while still syncing active workspace and turn boundaries.
**Impact:** Clicking `@` immediately produces one readable pill in the chat composer while preserving full metadata for the agent.

### Turn-Boundary Gating for `PreInvocation` Cleanup

**Choice:** Track per-conversation turn signatures (`initialNumSteps|lastUserInput`) and an `invocationNum > 1` bootstrap guard via `StagedContextStore.recordAndCheckNewTurn()` so `workspace-hook.ts` clears non-pinned `@` selections and emits `turn_started` / `workspace_synced` only when a new user turn begins.
**Alternatives considered:** Clear pills on every `PreInvocation` event; never auto-clear pills.
**Rationale:** Antigravity invokes `PreInvocation` before every internal LLM tool-loop step inside an agent turn. Clearing on every hook call caused pills queued by the user while the agent was still working to disappear after a few seconds.
**Impact:** Users can stage `@` context for their next question while the agent is actively working without losing pills mid-turn.

### Slim Global Sticky Topbar and Symmetric Interactive KPI Strips

**Choice:** Keep only global controls inside sticky `.topbar` (toolbar, `Last updated` + inline `.git-inline-pill`, and full-width `.tabs`). Move `Items`-specific `.coverage-strip`, unified clickable `.stats` (`stat filter-btn`), search/sort, and `.evidence-bar` inside `#tabItems`, and add matching interactive `.stats.stats-compact` strips to `Decisions` and `Inbox`.
**Alternatives considered:** Leave `Items` stats inside `.topbar`; move `Items` stats down without adding KPI strips to `Decisions` and `Inbox`.
**Rationale:** Keeping `Items` controls above `.tabs` made `.topbar` ~310px tall on `Items` and caused a ~210px vertical jump when switching to `Decisions` or `Inbox`, while duplicating status counts across `.stats` and `.filters`. Unifying `.stat.filter-btn` removes duplication, recovers over 200px of vertical reading room, preserves test/demo selectors, and gives all three tabs a consistent layout grammar.
**Impact:** Identical sticky topbar height across all tabs, zero vertical shift on tab switch, and consistent filtering UX across `Items`, `Decisions`, and `Inbox`.

## Trade-offs

- **Kept MCP server name `open-items-tracker` unchanged:** `agy plugin validate --strict` emits a pre-existing warning about the 42-character prefix `mcp_open-items-tracker_open-items-tracker_`, though all 24 tool names are <= 18 characters and load normally. Renaming the server would break existing permission grants and skill references.
- **Unified `--oit-gutter` at `16px` (`aux`) / `20px` (`global`):** Rejected an earlier `8px` gutter as too cramped compared to Antigravity's native chat pane margin; `16px` recovers half of the previous stacked `34px` double padding while matching host chrome alignment.

## Problems & Solutions

### Stacked 34px Lateral Margin and Overridden Theme Accent

**Problem:** `body { padding: 0 20px }` from [webview.css](media/webview.css) stacked onto `#app { padding: 14px }` from [antigravity-theme.css](media/antigravity-theme.css), and `--oit-primary` resolved to blue (`--color-text-info`) instead of the user's dark theme primary seed (`#E18D00`).
**Solution:** Reordered `<style>` injection in [build-plugin.js](scripts/build-plugin.js) so `webviewCss` loads before `themeCss`, unified lateral spacing under `--oit-gutter`, and prioritized `--color-ring-primary` ahead of `--color-text-info`.

### Cross-Process Stale State Between Hook and MCP Server

**Problem:** Hook writes to `state.json` and `activity.jsonl` happened in short-lived Node processes outside the long-running MCP stdio server process.
**Solution:** Added `mtimeMs`-based reload and atomic `.tmp` + rename writes to `PluginStateStore` in [trackerSession.ts](src/antigravity/trackerSession.ts), and added historical hydration plus `{ watchExternal: true }` tailing to `ActivityBus.attachWriter()` in [activityBus.ts](src/antigravity/activityBus.ts).

## Files Modified

- [plugin-src/workspace-hook.ts](plugin-src/workspace-hook.ts) (new), removed legacy Sidecar and `inject-context.ts` files
- [plugin-src/mcp-app-client.ts](plugin-src/mcp-app-client.ts), [plugin-src/mcp-main.ts](plugin-src/mcp-main.ts), [plugin-src/contextTrayController.ts](plugin-src/contextTrayController.ts), [plugin-src/README.md](plugin-src/README.md)
- [scripts/build-plugin.js](scripts/build-plugin.js)
- [src/antigravity/stagedContextStore.ts](src/antigravity/stagedContextStore.ts), [src/antigravity/activityBus.ts](src/antigravity/activityBus.ts), [src/antigravity/trackerSession.ts](src/antigravity/trackerSession.ts), [src/antigravity/trackerMcpTools.ts](src/antigravity/trackerMcpTools.ts)
- [src/shared/types.ts](src/shared/types.ts), [src/webview/webviewMain.ts](src/webview/webviewMain.ts), [src/webview/decisionView.ts](src/webview/decisionView.ts), [src/webview/inboxView.ts](src/webview/inboxView.ts)
- [media/webview.css](media/webview.css), [media/antigravity-theme.css](media/antigravity-theme.css)
- [src/test/stagedContext.test.ts](src/test/stagedContext.test.ts)
