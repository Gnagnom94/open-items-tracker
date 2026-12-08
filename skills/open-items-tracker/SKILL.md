---
name: open-items-tracker
description: >-
  Supports parameters - /open-items-tracker [scan | update | reconcile | check].
  Scan a project's formal documentation (requirements specs, functional/technical
  analysis, proposals, system design), call minutes, diary entries, codebase state and
  conversation context to generate or update a consolidated open-items backlog
  (`docs/open-items.md`) backed by a decision register (`docs/decisions/`).
  Every item carries provenance: the decision that governs it and verified evidence
  (implemented, prototype-only, spec-only). Use whenever the user asks to track open
  items, generate or update the backlog, find what's left to build, audit requirements
  coverage, reconcile implemented vs. planned features, or realign the backlog after
  new decisions supersede old ones — e.g. "aggiorna gli open items", "cosa manca da
  fare", "genera il backlog", "controlla cosa resta da implementare", "riallinea il
  backlog con le nuove decisioni", "le decisioni sono cambiate", "cosa va rifatto",
  "la percentuale di completamento non torna", "update the backlog", "what's left to
  build", "reconcile requirements", "which done items are now obsolete". Also trigger
  after a client call that changes earlier decisions, or after a significant
  development session.
license: MIT
metadata:
  author: Matteo Atzeni
  version: 2.1.1
  updated: '2026-09-18'
---
# Open Items Tracker

## Parameters & Execution Modes

| Mode | Writes files | What it does |
|---|---|---|
| `scan` | no | Read-only analysis: coverage, drift, broken evidence, decision conflicts. |
| `update` (default) | yes | Incremental pass: new items, status changes, new decisions since last update. |
| `reconcile` | yes | Full realignment: migrate a v1 backlog, (re)build the decision register, run the conflict matrix, re-verify every item's evidence. Use when the backlog is untrustworthy or decisions changed substantially. |
| `check` | no | Run only `scripts/check_open_items.py` and report its findings. |

If the user runs `update` on a backlog without the `<!-- open-items-schema: v2 -->` marker, stop and propose `reconcile` first — an incremental update on top of an unverified backlog adds new items to data nobody trusts.

## Why This Matters

In projects with formal documentation there is always a gap between what was *planned* and what is *actually implemented*. This skill turns that gap into an actionable checklist.

But a checklist alone rots in a predictable way, and v1 of this skill fell into it:

1. **"Done" silently means different things.** A requirement clicked through in a mockup and a requirement shipped in the product both become `[x]`. The completion percentage then measures nothing.
2. **Decisions change, items don't.** A client call reverses an earlier choice. The new requirement is added as an open item, but the old item — built under the old decision — stays `[x]`. Now the backlog says the old design is done *and* the new one is pending, and nobody knows the old code must be undone.
3. **References drift.** Files move, folders get renamed, the prototype is split from the product. Links in "done" items point at paths that no longer exist, and nobody notices because nobody clicks them.

The fix is **provenance**. Every item records *which decision governs it* and *what evidence proves its state*. Decisions live in a separate register where they are superseded, never deleted. With those two fields, old decisions and old development stay traceable without polluting the new ones.

## Core Model (read before any mode)

Three rules. The detailed grammar is in `references/backlog-format-v2.md`.

**1. The checkbox is product truth only.** `[x]` means implemented in the real product *and* verified by an existing path. Everything else is `[ ]`.

**2. Every item carries an evidence tag** (canonical English tokens, whatever the document language):

| Tag | Meaning |
|---|---|
| `Impl` | Implemented in the product codebase; linked paths exist. |
| `Proto` | Only in a prototype / demo / mockup; not in the product. |
| `Spec` | Decided and specified; not built anywhere. |
| `TBD` | The governing decision is missing, contested, or being redefined. Do not build. |

**3. Lifecycle markers make change explicit:**

| Marker | Meaning |
|---|---|
| 🔄 | Partial — specify what exists and what's missing. |
| ♻️ | **Rework** — something was built (`Impl` or `Proto`) under a decision that has since been superseded. Must carry the decision change `ADR-old → ADR-new` and a delta `Oggi: … → Target: …`. |
| 🔮 | Future phase — excluded from coverage. |
| ⛔ | Obsolete — the requirement no longer exists, or was absorbed by another item. Moved to the archive section, never deleted. |

**Never reopen a superseded item as a plain `[ ]`.** That erases the one fact that matters most — there is existing work to undo. Mark it ♻️. When the replacement item is done and the old work is removed or adapted, move the ♻️ item to the archive as ⛔ `assorbito da <ID>`.

**Never report a single completion percentage that mixes `Impl` and `Proto`.** Report them separately.

## Step 1: Discover Project Sources

Map what exists before generating anything.

**Locate the backlog.** Look for `docs/open-items.md`, then `docs/releases/open-items.md`, then any `open-items*.md` under `docs/`. If one exists elsewhere, use it — never create a second backlog.

**Locate the decision register.** `docs/decisions/` (index `README.md` + `ADR-NNNN-slug.md` files). If missing, `reconcile` creates it; `update` asks before creating it.

**Locate the prototype, if any.** Look for `demo/`, `mockup/`, `prototype/`, `poc/`, or a static click-through app separate from the product. Paths under it produce `Proto` evidence, never `Impl`. If ambiguous, ask the user which directories are product and which are prototype, and record the answer in the backlog header.

### Primary sources — what the system must do
- `docs/proposal/` and similar: Requisiti Funzionali, Analisi Funzionale, Analisi Tecnica, Proposta Progettuale, System Design, Stima Tempistiche.
- Extract every requirement that implies implementation work.

### Decision sources — how the requirements changed over time
- Call minutes: `docs/calls/` (the `## Key Decisions Made` section produced by `call-analyzer`; prefer `reorganized/` over raw transcripts).
- Diary entries: `docs/diary/**` (the `## Decisions` section produced by `decision-diary`).
- Current conversation: decisions taken in this session.

### Living sources
- Existing backlog and decision register.
- Diary `## Open Items` sections.

### Codebase state
- Backend models, views, serializers, migrations; frontend views, routes, composables; tests.

## Step 2: Build or Refresh the Decision Register

Follow `references/decision-register.md`. In short:

1. Walk decision sources **in chronological order**.
2. For each decision not yet in the register, create an ADR with `id`, `title`, `status: accepted`, `date` and `source`. Six fields, nothing else: the items a decision governs come from the backlog lines that reference it, so they are never listed in the file.
3. When a decision contradicts an earlier ADR on the same subject:
   - **Full contradiction** → new ADR `supersedes: [old]`, old ADR `status: superseded`. The inverse link is derived — never write `superseded_by`.
   - **Partial overlap** (the new decision narrows, extends, or coexists with the old one) → **do not decide alone.** Collect it for the conflict matrix in Step 4 and ask the user.
4. When a later decision contradicts a **signed or contractual document** (proposal, offer, specification annex), flag the ADR `scope_change: true`. That's a potential change request with commercial impact — mention it explicitly in the summary.
5. Regenerate the index: `python <skill-dir>/scripts/check_open_items.py --repo-path . --write-index`. Never hand-edit `docs/decisions/README.md`.

**One relationship is written by hand (`supersedes`); everything else is derived.** That is what keeps a register of fifty files maintainable: one change, one edit.

Never delete or rewrite the body of a superseded ADR. Its reasoning explains why the existing code looks the way it does.

## Step 3: Extract Requirements and Link Them to Decisions

For each requirement capture: ID (if present), module, description, priority, and the ADR(s) that govern it.

- Keep existing IDs stable. **Never renumber.** New items take the next free ID in their module.
- A new item that replaces an old one names it: `sostituisce RF-1.12`.
- Requirements from the original spec with no later decision are governed by an ADR that records the spec itself (one ADR per spec document is enough — see the register reference).

## Step 4: Conflict Matrix (`reconcile`, and `update` when new ADRs appeared)

For each ADR that is new since the last run, find every existing item it affects — by `affects` IDs, by subject keywords, and by the code areas involved. Classify each pair:

| Class | Action |
|---|---|
| `supersedes` | Old item → ♻️ (if built) or ⛔ (if never built). |
| `narrows` / `extends` | Ask the user: rework the old item, or keep it and add the delta as a new item? |
| `coexists` | Old item stays; add the new ADR to its references if relevant. |
| `unrelated` | No change. |

Present the matrix as a table **before writing anything**, with `supersedes` rows pre-filled and `narrows`/`extends` rows marked as questions. Partial overlaps are where a silent guess does the most damage — e.g. a new "Totem with PIN" decision may fully replace QR clocking, or only replace it on fixed sites while GPS stays for mobile patrols. Only the user knows.

## Step 5: Verify Evidence Against the Codebase

For every item, establish the evidence tag from the code, not from the previous backlog:

1. **Run the validator first**: `python <skill-dir>/scripts/check_open_items.py --repo-path <project-root>`. It reports broken links, suggests where moved files went, and flags items whose governing ADRs are all superseded.
2. For each `Impl` claim, confirm the capability exists: the model/field, the endpoint, the view/route. A file existing is necessary, not sufficient — check the relevant symbol with a code search.
3. A link resolving only inside the prototype directory → `Proto`.
4. A link that resolves nowhere and has no relocation suggestion → evidence is lost; downgrade to `Spec` and note `evidenza non trovata`.
5. The reverse check: look for requirements marked `Spec`/`TBD` that are **already built**. Upgrade them — a backlog that underreports is as misleading as one that overreports.

## Step 6: Collect Action Items from Calls, Diary and Session Context

Tasks must live in **one** place: the backlog. Call minutes and diary entries are inputs, not parallel to-do lists.

- **Call minutes**: the rows of every `Action Items` table.
- **Diary**: `## Open Items` — unchecked, not superseded by later work, still relevant.
- **Current conversation**: features completed, issues found, decisions creating follow-ups, deliberate technical debt.

When an action item becomes a backlog item, **write the back-reference into the source line** so it is never imported twice and the minutes stay readable:

```markdown
| Predisporre istanza di test SGIT | Matteo Atzeni | High | 2026-09-30 | Pending → RF-6.8 |
- [ ] Ricevere il glossario ufficiale → RF-1.31
```

Three outcomes, all written into the source line so the entry never comes back:

| Outcome | Back-reference | When |
|---|---|---|
| Imported | `→ RF-1.31` (the new item) | Backlog work nobody tracks yet. |
| Linked | `→ RF-4.12` (an existing item) | Already covered by an item — don't create a duplicate. |
| Discarded | `→ —` | Not backlog work: tasks owned by the client ("inviare il documento…"), one-off reminders. |

Skip rows that already carry a `→ <ID>` or `→ —` reference. Before creating an item, check for one that already covers it (the Open Items Tracker extension shows a similarity hint in its Inbox tab); when in doubt, ask rather than creating a duplicate.

An action that is a *question* or a *document to receive* is still a backlog item when someone must act on it; it is not an ADR.

## Step 7: Generate the Backlog

Write the file using `references/backlog-format-v2.md`: schema marker, header with prototype/product paths and register link, legend, modules, archive section. **Do not write a metrics table into the file** — the Open Items Tracker VS Code extension computes coverage live from the item grammar, and a static table goes stale on the first edit. Metrics belong in the chat summary (Step 8).

### Formatting rules
1. Group by module or functional area, matching the formal docs.
2. One item per line: checkbox, bold ID and title, markers, evidence tag, ADR references, links, note.
3. Links use **project-root-relative paths** (`[model.py](backend/app/model.py#L5-L24)`). Never `file:///` or absolute paths.
4. Emoji module headers for scanning: 🎫 workflow · 🔀 routing · 🔐 security · 👥 users · 🧪 testing · 📊 reporting · 🤖 AI/ML · 📋 general · ⚙️ infrastructure · 🗄️ archive.
5. Write in the language of the formal documentation; keep evidence tags and markers canonical.

## Step 8: Confirm with the User

Before writing, show:
1. **Metrics** from `check_open_items.py` (the extension shows the same numbers): `Impl` done / partial, `Proto` only, `Spec`, `TBD`, ♻️ rework, 🔮 future, ⛔ archived. Coverage = `Impl` done over non-future, non-archived items.
2. **What changed since the last backlog**, especially items whose status went *down* (`[x]` → `Proto`, `[x]` → ♻️). Explain each downgrade in one line — these are the ones the user needs to see.
3. **Conflict matrix questions** still open (Step 4).
4. **Scope changes** flagged in Step 2.
5. **Top 3–5 open items** by priority.

Write only after the user confirms. In `scan` and `check` modes, stop here.

## Step 9: Suggest Next Steps

1. Show the paths of the backlog and of new/changed ADRs.
2. Run the validator again and report a clean result (or the remaining warnings).
3. Regenerate the index (`--write-index`) and suggest committing backlog, register and the minutes you wrote back-references into **together**: `git add docs/decisions docs/calls docs/diary <backlog-path> && git commit -m "Docs: reconcile open items with decision register"`.
4. If `decision-diary` is available, suggest logging the reconciliation.

### The pipeline rule (tell the user once, on first `reconcile`)
After every call that produces decisions: `call-analyzer` → new ADRs → conflict matrix → backlog update, **in the same commit**. Drift starts the first time a call is analysed without updating the register. Optionally wire `scripts/check_open_items.py` into CI or a pre-commit hook — it exits non-zero on errors.

## Edge Cases

- **No formal documentation**: build the backlog from the codebase, README and conversation. State in the header that it is code-derived. Create ADRs only for decisions actually found in calls/diary/conversation.
- **First-time creation**: create backlog and register from scratch; this is a `reconcile` in practice.
- **v1 backlog found**: see `references/reconcile-playbook.md`. Preserve every item and ID; the migration only adds evidence, ADR references, and markers.
- **No prototype in the project**: the `Proto` tag is simply never used; don't mention it in the summary.
- **Decision with no requirement ID**: create the item with the next free ID in the most relevant module and reference the ADR on that line — the link only goes this way.
- **Multiple projects / monorepo**: ask which project, or use the one matching the working directory. Each project has its own backlog and register.
- **Very large formal docs** (500+ lines each): prefer the requirements matrix / traceability table if one exists.
- **User rejects a supersession** in the conflict matrix: keep both items active, and record the relationship as `coexists` in the new ADR's `notes` so the question is not asked again on the next run.

## Bundled Resources

- `references/backlog-format-v2.md` — item grammar shared with the VS Code extension, header, legend, archive, structural rules, full examples. Read before Step 7.
- `references/decision-register.md` — ADR template, statuses, supersession rules, extraction from calls and diary, precedence. Read before Step 2.
- `references/reconcile-playbook.md` — the one-off realignment of a drifted or v1 backlog, step by step. Read at the start of `reconcile`.
- `scripts/check_open_items.py` — validator (stdlib only). Broken links with relocation suggestions, checkbox/evidence consistency, unknown or superseded ADRs, rework completeness, duplicate IDs, register consistency, metrics. `--json` for machine output, `--write-index` to regenerate `docs/decisions/README.md`.

## The Open Items Tracker VS Code extension

The extension reads the same backlog, the same register and the same sources, and keeps them in one place across four synchronized tabs:

- **Items tab** — product coverage over `Impl` evidence only, interactive KPI strip, evidence filter, ADR chips that open the decision, an inline **Provenance Lineage Drawer** (Sources, Decisions, Inbox, Related & Code with 1-click jump to the 2D Map), an in-panel **Check** validator with clickable line links, and a ⋯ menu per item (link a decision, create one, mark rework).
- **Decisions tab** — every ADR with its derived links, interactive KPI filters, the items it governs, and its inconsistencies. Each decision opens in a parsed, editable view (fields, sections, and `Map ↗` jump); "Supersede…" marks a decision superseded — by an existing decision or a new one — updates the files, regenerates the index and moves the *selected* items to ♻️ rework in one action.
- **ADR editor** — `decisions/ADR-*.md` files open parsed by default (the markdown stays one "Reopen with…" away) with direct `Map ↗` jump; edits go through the document, with VS Code's own undo.
- **Inbox tab** — action items from `docs/calls/` and `docs/diary/` not handled yet: import, link to an existing item, discard (`→ —`), or inspect in the 2D Map, each writing the back-reference into the source.
- **Map tab (2D Provenance Map)** — interactive layered SVG DAG tracing `Sources → Decisions → Inbox → Items`, with Focus/Overview modes, layer KPI masks, persistent search, docked Node Inspector, keyboard accessibility, and native mobile multi-touch pan/pinch gestures.
- Multi-file actions are one transaction: undone together with Ctrl+Z or the notification's Undo.

When the user has it installed, prefer it for single mechanical edits (one supersession, one import) and use this skill for what needs reading and judgement: extracting decisions from minutes, the conflict matrix, reconciliation. Both write the identical format, so they can be used interchangeably.
