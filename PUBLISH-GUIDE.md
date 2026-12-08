# Guida alla Pubblicazione e Rilascio

Questo repository produce due artefatti sincronizzati dallo stesso numero di versione (`package.json`):

1. **Estensione VS Code / Open VSX (`.vsix`)**: per VS Code, Cursor, Windsurf e Antigravity IDE, pubblicata automaticamente via GitHub Actions su **Open VSX** e **VS Code Marketplace**.
2. **Plugin Google Antigravity (`dist/plugin/open-items-tracker/`)**: bundle MCP App SEP-1865 + 18 tool Fail-Fast + hook + skill bundled.

---

## Setup iniziale (una tantum)

### 1. Crea i Personal Access Token

| Marketplace | Dove creare il token | Secret GitHub |
| --- | --- | --- |
| **Open VSX** | [open-vsx.org/user-settings/tokens](https://open-vsx.org/user-settings/tokens) | `OVSX_PAT` |
| **VS Code Marketplace** *(opzionale)* | [dev.azure.com](https://dev.azure.com) -> User Settings -> Personal Access Tokens | `VSCE_PAT` |

> **Nota:** Per il VS Code Marketplace, il PAT deve avere lo scope `Marketplace > Manage`.

### 2. Aggiungi i token come GitHub Secrets

1. Vai su **GitHub -> Repository -> Settings -> Secrets and variables -> Actions**
2. Clicca **"New repository secret"**
3. Aggiungi `OVSX_PAT` con il valore del token Open VSX
4. *(Opzionale)* Aggiungi `VSCE_PAT` per pubblicare anche sul VS Code Marketplace

> Se `VSCE_PAT` non è configurato, il workflow pubblica solo su Open VSX senza errori.

---

## Checklist pre-rilascio (QA & E2E)

Prima di effettuare il version bump e il tag, esegui tutti i controlli:

```powershell
# 1. Type-check, lint e build di entrambi i target
npm run check-types
npm run plugin:check-types
npm run lint
npm run package
node scripts/build-plugin.js --production

# 2. Suite test completa VS Code Extension Host (Electron) + unit test
npm test

# 3. E2E browser Playwright (VS Code CSP, ADR Editor, Antigravity aux/global, mobile touch 390x844)
npm run test:e2e

# 4. Validazione manifest plugin Antigravity (se agy CLI disponibile)
npm run plugin:validate

# 5. Verifica pacchetto .vsix (controlla che media/screenshots, media/demos e dist/plugin siano esclusi)
npx @vscode/vsce ls
```

---

## Come rilasciare una nuova versione (es. `1.0.0`)

### 1. Aggiorna la versione in `package.json`

```json
"version": "<X.Y.Z>"
```

La build del plugin (`scripts/build-plugin.js`) legge automaticamente la versione da `package.json` per `plugin.json` e per l'handshake MCP App.

### 2. Aggiorna `CHANGELOG.md`

Sposta le voci da `## [Unreleased]` sotto `## [<X.Y.Z>] - YYYY-MM-DD`.

### 3. Rebuild del plugin locale (se installato in Antigravity)

```powershell
node scripts/build-plugin.js --production
Copy-Item -Path "dist\plugin\open-items-tracker\*" -Destination "$env:USERPROFILE\.gemini\config\plugins\open-items-tracker" -Recurse -Force
```

### 4. Committa, tagga e pusha

```bash
git add -A
git commit -m "Project: release v<X.Y.Z>"
git tag v<X.Y.Z>
git push origin main --tags
```

### 5. Il workflow GitHub Actions completa la pubblicazione

Il push del tag `v*` avvia `.github/workflows/publish.yml` che:

1. Verifica che la versione nel tag corrisponda a `package.json`
2. Compila e pacchettizza l'estensione (`.vsix`)
3. Compila e zippa il plugin Google Antigravity (`open-items-tracker-antigravity-plugin-<X.Y.Z>.zip`)
4. Pubblica su Open VSX
5. Pubblica su VS Code Marketplace *(se `VSCE_PAT` è configurato)*
6. Crea una GitHub Release con allegati sia il `.vsix` sia lo zip del plugin Antigravity

---

## Pubblicazione manuale (dry run / fallback)

Dal tab **Actions -> Publish Extension -> Run workflow** puoi avviare un **Dry run** (solo `.vsix` senza pubblicazione).

In locale, come fallback:

```bash
# Pacchettizza il .vsix
npm run release:package

# Pubblica su Open VSX (richiede OVSX_PAT)
npm run release:ovsx

# Pubblica su VS Code Marketplace (richiede VSCE_PAT)
npm run release:vsce
```

> **Tip (PowerShell):**
> ```powershell
> [System.Environment]::SetEnvironmentVariable("OVSX_PAT", "il-tuo-token", "User")
> [System.Environment]::SetEnvironmentVariable("VSCE_PAT", "il-tuo-token", "User")
> ```
