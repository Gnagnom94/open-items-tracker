# AGENTS.md: Open Items Tracker

Entry point operativo per agenti AI e contributor del repository `open-items-tracker-vscode-extension`.

## Architettura

Il progetto compila **due target** a partire da un'unica base TypeScript e una sola UI webview:

1. **Estensione VS Code / Cursor / Windsurf / Antigravity IDE** (`dist/extension.js` + `dist/webview.js` + `media/webview.css`):
   - Entry: `src/extension.ts`
   - Host webview condiviso: `src/webviewHost.ts` (esteso da `src/sidebarProvider.ts`, `src/panel.ts`, `src/customEditorProvider.ts`), più l'editor ADR standalone `src/decisionEditorProvider.ts`.
   - Comandi: `openItemsTracker.showPanel`, `openItemsTracker.openMap`, `openItemsTracker.skillStatus`, `openItemsTracker.revealItem`.
2. **Plugin Google Antigravity (MCP App SEP-1865)** (`dist/plugin/open-items-tracker/`):
   - Builder: `scripts/build-plugin.js` (usa `plugin-src/mcp-main.ts`, `plugin-src/mcp-app-client.ts`, `plugin-src/workspace-hook.ts`, `src/webview/webviewMain.ts`, `media/webview.css`, `media/antigravity-theme.css`).
   - Core MCP: `src/antigravity/` (`trackerMcpTools.ts`, `trackerMcpResources.ts`, `trackerSession.ts`, `skillRulesValidator.ts`, `stagedContextStore.ts`, `activityBus.ts`, `stdioServer.ts`).

### Moduli puri condivisi (`src/shared/`)

Devono restare 100% privi di import DOM, Node `fs` o `vscode`:

- `src/shared/types.ts`: contratti condivisi host <-> webview <-> MCP.
- `src/shared/provenanceGraph.ts`: costruzione del grafo di provenienza (`Source -> Decision -> supersedes -> Item`, `Source -> Inbox -> Item`, `item-ref`), estrazione lineage cicli-safe, BFS multi-sorgente `O(V + E)` (`extractSubgraphWithCounts`), layout DAG stratificato.
- `src/shared/viewportGestures.ts`: macchina a stati multi-pointer per pan con deadzone, pinch-to-zoom ancorato al midpoint, rebase `2 -> 1`, tap/double-tap e `pointercancel`.

### CSS e Temi

- `media/webview.css` usa esclusivamente variabili `--vscode-*` (nessun riferimento `--oit-*`) per garantire compatibilità nativa su VS Code Dark/Light/High-Contrast.
- `media/antigravity-theme.css` viene iniettato **dopo** `media/webview.css` nel solo bundle MCP App Antigravity per mappare i token host (`--color-ring-primary`, `--oit-gutter`).

## Comandi di Build, Test e QA

```bash
npm run check-types                # TypeScript estensione + webview + test
npm run plugin:check-types         # TypeScript plugin Antigravity
npm run lint                       # ESLint su src/
npm run compile                    # Build esbuild estensione + webview
node scripts/build-plugin.js --production  # Build plugin Antigravity
npm run compile-tests              # Compila test in out/
npm test                           # Suite completa Electron VS Code (@vscode/test-cli)
npm run test:e2e                   # Suite E2E Playwright (VS Code CSP + Antigravity + Mobile touch)
node scripts/generate-screenshots.mjs      # Rigenera PNG in media/screenshots/
```

Su Windows PowerShell 5.1 non usare `&&` o `||`; separa i comandi con `;` controllando `$LASTEXITCODE`.

## Invarianti e Regole di Progetto

- **Parità tra i due target**: ogni nuova feature di UI o validazione aggiunta al plugin Antigravity (Lineage Drawer, 2D Map, `Check`, controlli touch/tastiera) deve funzionare anche nell'estensione VS Code / Antigravity IDE senza dipendere da `antigravity-theme.css` né da API MCP-only.
- **Pacchetto `.vsix` snello**: `.vscodeignore` esclude `media/demos/**`, `media/screenshots/**`, `plugin-src/**`, `dist/plugin/**`, `scripts/**`, `out/**`.
- **Schema v2 & Decision Register**: la coverage conta solo `[x]` con evidenza `Impl` su item non `Future` e non `Archived`. Solo `supersedes` è scritto a mano negli ADR; tutto il resto (`supersededBy`, `governs`, `movedAway`, `decisions/README.md`) è derivato.
- **Commit convention**: usa prefissi di scope (`Project:`, `Frontend:`, `Backend:`, `Infra:`, `Docs:`) in inglese e modo imperativo (`<Scope>: <descrizione breve>`).
- **Versioning**: la versione sorgente è unica in `package.json`; non eseguire version bump né creare tag `v*` senza richiesta esplicita.
