# Open Items Tracker: Developer Quickstart

Guida rapida per sviluppare, debuggare e testare l'estensione VS Code / Antigravity IDE e il plugin MCP App di Open Items Tracker.

## Struttura del repository

- `src/`: host estensione VS Code (`extension.ts`, `webviewHost.ts`, `customEditorProvider.ts`, `decisionEditorProvider.ts`, `sidebarProvider.ts`, `panel.ts`, `parser.ts`, `decisions.ts`, `inbox.ts`, `registerActions.ts`, `transaction.ts`, `skillInstaller.ts`).
- `src/shared/`: moduli puri condivisi (zero dipendenze DOM/Node/VS Code): `types.ts`, `provenanceGraph.ts` (grafo e layout DAG 2D), `viewportGestures.ts` (controller multi-touch/mouse pan & pinch).
- `src/webview/`: client webview TypeScript bundlato in `dist/webview.js` (`webviewMain.ts`, `lineageView.ts`, `graphView.ts`, `decisionView.ts`, `inboxView.ts`, `dom.ts`, `gitDiff.ts`, `htmlTemplates.ts`).
- `src/antigravity/`: server MCP stdio, 18 tool Fail-Fast, validatore Schema v2 (`skillRulesValidator.ts`), `trackerSession.ts`, `activityBus.ts`, `stagedContextStore.ts`.
- `plugin-src/`: entrypoint del plugin Antigravity (`mcp-main.ts`, `mcp-app-client.ts`, `contextTrayController.ts`, `workspace-hook.ts`).
- `media/`: fogli di stile (`webview.css`, `antigravity-theme.css`), GIF demo (`media/demos/`), screenshot README (`media/screenshots/`).
- `skills/`: skill bundled (`open-items-tracker`, `call-analyzer`, `decision-diary`).

## Avvio e Debug in VS Code / Antigravity IDE

1. Installa le dipendenze: `npm install`
2. Compila in modalità watch: `npm run watch`
3. Premi `F5` per aprire un **Extension Development Host** con l'estensione caricata
4. Apri un file `open-items.md` (es. `open-items.md` in root) e lancia `Open Items Tracker: Show Panel` oppure `Open Items Tracker: Open 2D Provenance Map` dalla Command Palette (`Ctrl+Shift+P`)

## Build dei due target

```bash
# Target 1: Estensione VS Code / Antigravity IDE (dist/extension.js + dist/webview.js)
npm run compile

# Target 2: Plugin Google Antigravity (dist/plugin/open-items-tracker/)
npm run plugin:build
```

## Test e QA

```bash
# Typecheck + ESLint
npm run check-types
npm run plugin:check-types
npm run lint

# Suite completa VS Code Extension Host (Electron + unit tests)
npm test

# Coverage report deduplicato
npm run coverage

# E2E browser Playwright (VS Code strict CSP, ADR Editor, Antigravity aux/global, Mobile 390x844 touch)
npm run test:e2e

# Rigenera screenshot ad alta risoluzione per il README
node scripts/generate-screenshots.mjs
```

Per il flusso di rilascio e pubblicazione sui marketplace vedi [PUBLISH-GUIDE.md](PUBLISH-GUIDE.md).
