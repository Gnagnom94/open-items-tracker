# Reconcile Playbook

Use at the start of `reconcile`: a v1 backlog, a backlog whose completion percentage nobody believes, or a set of new decisions that invalidate earlier work.

The goal is not to rewrite the backlog. It is to **add provenance to what's there** so every item's state becomes checkable, and to make superseded work explicit instead of silently "done". Every existing item and ID survives.

## Phase 0 — Baseline (read-only)

1. Run the validator on the current backlog:
   `python <skill-dir>/scripts/check_open_items.py --repo-path <project-root>`
2. Note from its output:
   - how many links are broken, and whether they share a prefix (e.g. every `frontend/js/…` broken, with relocation suggestions under `demo/js/…`) — **a shared broken prefix usually means the prototype was moved out of the product tree, and every "done" item under it is prototype evidence**;
   - how many `[x]` items have no evidence tag (all of them, on v1).
3. Identify product vs. prototype directories (SKILL.md Step 1). Confirm with the user if it isn't obvious.
4. Tell the user the honest baseline before changing anything, e.g. *"50 of 53 done items point at the prototype; product coverage is 3/101, not 51%."* This is usually the most important sentence of the whole run.

## Phase 1 — Mechanical fixes

Changes that need no judgement. Do them first so later phases work on clean data.

1. **Relink moved files.** Apply relocation suggestions only when there is exactly one candidate and its path tail matches. Anything else → leave the link and flag it.
2. **Add the schema marker** `<!-- open-items-schema: v2 -->` as the first line.
3. **Evidence tags from links**:
   - all links under product dirs and resolving → `Impl`
   - all links under prototype dirs → `Proto`
   - no links, open item → `Spec`
   - links resolve nowhere → `Spec` + note `evidenza non trovata`
4. **Uncheck** every `[x]` that did not get `Impl`. Remove its strikethrough. Keep the original done date in the note: `prototipato (2026-06-08)`.

## Phase 2 — Decision register

1. Create `docs/decisions/` if missing.
2. Create one **baseline ADR per formal spec document** (proposal, requirements). `affects` = its requirement IDs.
3. Walk call minutes and diary entries **chronologically** and create ADRs for decisions (see `decision-register.md` for the threshold).
4. For each new ADR, set supersession against earlier ADRs **only for full contradictions** (`supersedes` on the new one, `status: superseded` on the old one — the inverse is derived). Collect partial ones for Phase 3.
5. Generate the index: `python <skill-dir>/scripts/check_open_items.py --repo-path . --write-index`.

Also sweep the action items (SKILL.md Step 6): rows in call minutes and diary `## Open Items` that never became backlog items. Import the ones still relevant and write the `→ <ID>` back-reference into the source line, so the three lists stop diverging.

## Phase 3 — Conflict matrix

For every non-baseline ADR, list affected items. Present one table per ADR, grouped by source call, most recent first:

```markdown
### ADR-0014 — Stato risorsa calcolato (call 2026-09-17)

| Item | Stato attuale | Relazione proposta | Azione proposta |
|---|---|---|---|
| RF-1.1 Distinzione Soci/Dipendenti | `Proto` | supersedes | ♻️ → target RF-1.28 |
| RF-1.13 Ciclo di vita matricole | `Proto` | narrows | ❓ rework o mantenere + delta? |
| RF-1.29 Bonifica maschera ruoli | `Spec` | coexists | aggiungere ADR-0014 ai riferimenti |
```

Rules:
- Pre-fill `supersedes` rows; mark `narrows`/`extends` with ❓ and ask.
- Ask per ADR, not per item — batch the questions so the user answers a call's worth of decisions at once.
- Also look for **the reverse gap**: items marked new/open whose capability already exists in product code (e.g. a model hierarchy already in migrations). Propose upgrading them.
- Record the user's answers in each ADR's `## Note`.

## Phase 4 — Apply

1. Superseded + built (`Impl`/`Proto`) → ♻️ with `ADR-old → ADR-new` and `Oggi: … → Target: …`.
2. Superseded + never built → move to archive as ⛔.
3. Add ADR references to every active item.
4. Remove any hand-written metrics table from the file (the extension computes coverage live); keep the before/after numbers for the report.
5. Run the validator; it must exit 0. Fix errors, leave warnings only if explained.

## Phase 5 — Report and handoff

Show the user:
- metrics **before → after**, split by evidence;
- the list of downgrades (`[x]` → `Proto`, `[x]` → ♻️) with one-line reasons;
- ♻️ items grouped by the ADR that caused them — this is the real rework plan;
- ADRs flagged `scope_change: true`;
- unresolved ❓ from the matrix, left as `TBD`.

Then explain the pipeline rule once (SKILL.md Step 9) and suggest committing register and backlog together.

## Pitfalls

- **Bulk-unchecking without telling the user.** The drop from "51%" to "3%" is correct and alarming. Explain it before writing, with the evidence.
- **Deciding partial overlaps yourself.** It looks efficient and produces a backlog that encodes a guess as a decision.
- **Turning every diary bullet into an ADR.** Implementation details (library choice, refactor approach) rarely govern backlog items. Register them only if an item depends on them.
- **Rewriting item titles to match new decisions.** The title stays; the new decision gets its own item or goes in the ♻️ delta. Renamed items break every earlier reference to them.
- **Trusting file existence as `Impl`.** A view file can exist while the capability doesn't. Check the symbol.
