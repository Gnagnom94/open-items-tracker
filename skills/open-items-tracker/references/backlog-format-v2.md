# Backlog Format v2

The grammar below is parsed by two tools, so keep to it exactly:

- `scripts/check_open_items.py` — the validator (links, ADR register, metrics).
- The **Open Items Tracker** VS Code extension (≥ 0.5.0) — renders the backlog, computes coverage live, and edits items in place. It recognises v2 by the schema marker and rewrites lines in the canonical form below, so hand-written variants get normalised on the first edit.

**No metrics in the file.** Coverage, evidence breakdown and rework counts are computed by the extension (and printed by the validator). A hand-maintained numbers table goes stale on the first edit and contradicts the live view — don't write one.

## File skeleton

```markdown
<!-- open-items-schema: v2 -->
# Open Items <Project>

Backlog consolidato delle attività aperte, riconciliato rispetto ai requisiti formali e al registro decisioni.

**Ultimo aggiornamento:** YYYY-MM-DD · **Registro decisioni:** [docs/decisions/](docs/decisions/README.md)
**Codice prodotto:** `backend/`, `frontend/src/` · **Prototipo:** `demo/`

<details><summary>Legenda</summary>

- `[x]` implementato nel prodotto e verificato · `[ ]` tutto il resto
- `Impl` prodotto · `Proto` solo prototipo · `Spec` solo specifica · `TBD` decisione mancante o in ridefinizione
- 🔄 parziale · ♻️ da rifare (decisione superata) · 🔮 fase futura · ⛔ obsoleto / assorbito
- `ADR-NNNN` decisione che governa l'item → [registro](docs/decisions/README.md)

</details>

---

## 📋 Modulo 1 — <Nome>
<Una riga di contesto sul modulo.>

- [x] ~~**RF-1.1: ...**~~ — `Impl` · ADR-0001 · done (YYYY-MM-DD). ...
- [ ] **RF-1.2: ...** — `Spec` · ADR-0004 · ...

---

## 🗄️ Archivio
Item obsoleti o assorbiti. Non si cancellano: spiegano perché il codice o la specifica erano fatti così.

- [ ] ~~**RF-1.12: ...**~~ ⛔ — `Proto` · ADR-0002 → ADR-0014 · assorbito da RF-1.31 (YYYY-MM-DD).
```

Structural rules the parsers rely on:

- Everything before the first `## ` heading is header: title, dates, legend. **Every `## ` heading is a module** — don't use `##` for anything that isn't a group of items.
- The last-update line is recognised as `Last updated: YYYY-MM-DD` or `**Ultimo aggiornamento:** YYYY-MM-DD` (bold variants included).
- A `## ` heading containing 🗄️ is the archive: its items are archived even without ⛔, and are excluded from coverage.
- `### ` headings are sub-sections inside a module.

## Item grammar

```
- [<x| >] <~~>**<ID>: <Title>**<~~> <markers> — `<Evidence>` · <ADR refs> · <note with links>
```

| Part | Rule |
|---|---|
| Checkbox | `[x]` only with `Impl` and no 🔄 / ♻️. |
| Strikethrough | Only on `[x]` items and ⛔ items. |
| ID | Stable, never renumbered. Formats like `RF-1.1`, `RF-GW-001`, `RNF-SEC-05`. Items without a formal ID are allowed but discouraged. |
| Markers | Zero or more of 🔄 ♻️ 🔮 ⛔, right after the bold title. |
| Evidence | Exactly one of `` `Impl` `` `` `Proto` `` `` `Spec` `` `` `TBD` ``, in backticks. |
| ADR refs | One or more `ADR-NNNN`. Supersession inside an item is written `ADR-old → ADR-new`. |
| Links | Markdown links, project-root-relative, optional `#Lx-Ly`. Every link must resolve. |
| Separators | ` — ` (space, em dash, space) once, between title/markers and metadata. ` · ` (space, middle dot, space) between metadata segments. Metadata ends at the first segment that isn't evidence, an ADR segment, or `done (date).`; everything after is the note. |
| Done date | `done (YYYY-MM-DD).` is the last metadata segment of a `[x]` item; the note follows it after a space. |

## Examples per state

**Implemented and valid**
```markdown
- [x] ~~**RF-7.1: Interrogazione in linguaggio naturale**~~ — `Impl` · ADR-0021 · done (2026-09-17). [sql_generator.py](backend/genbi/services/sql_generator.py), [GenBiView.vue](frontend/src/views/genbi/GenBiView.vue).
```

**Partial in product**
```markdown
- [ ] **RF-2.2: Worker CSP di generazione turni** 🔄 — `Impl` · ADR-0005 · Fatto: endpoint e modello job in [views.py](backend/scheduling/views.py). Manca: integrazione OR-Tools, gestione timeout.
```

**Prototype only** (was `[x]` in v1)
```markdown
- [ ] **RF-4.3: Dashboard gestione scoperti** — `Proto` · ADR-0001 · Mockup in [ScopertiView.js](demo/js/views/ScopertiView.js); nessuna implementazione in `frontend/src/`.
```

**Specified, not built**
```markdown
- [ ] **RF-1.28: Stato risorsa calcolato algoritmicamente** — `Spec` · ADR-0014 · sostituisce RF-1.1. Stato derivato dalla validità di Matricola Socio e Matricola Dipendente; nessuna selezione manuale.
```

**Rework** — built under a superseded decision
```markdown
- [ ] **RF-1.1: Distinzione Soci/Dipendenti** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Oggi: stato selezionato a mano in [AnagraficaTable.js](demo/js/components/anagrafica/AnagraficaTable.js) → Target: stato calcolato (RF-1.28). Rimuovere la selezione manuale.
```
A ♻️ item must have: an `ADR-old → ADR-new` arrow whose right side is an `accepted` ADR, and the `Oggi: … → Target: …` delta. The left side may be `superseded` (the old decision is dead everywhere) or a still-accepted baseline (the old decision is dead *for this item only* — see precedence rule 2 in `decision-register.md`). When the target item is done and the old behaviour is gone, move it to the archive.

**Which ADRs govern an item**: every ADR referenced, except those on the left of an arrow. An active item (not ♻️, not ⛔) whose governing ADRs are all non-`accepted` is an error — it is following a decision that is no longer in force.

**Decision missing or contested**
```markdown
- [ ] **RF-3.3: Validazione geofencing** — `TBD` · ADR-0006 · In attesa di chiarimento: il Totem con PIN (ADR-0015) sostituisce il GPS anche per le ronde mobili? Non sviluppare finché non è deciso.
```

**Future phase**
```markdown
- [ ] **RF-2.3: Ottimizzazione AI dei vincoli deboli** 🔮 — `Spec` · ADR-0001 · Fase 2 da proposta.
```

**Archived**
```markdown
- [ ] ~~**RF-1.12: Gerarchia Gruppo → Commessa → CdC**~~ ⛔ — `Proto` · ADR-0002 → ADR-0013 · assorbito da RF-1.31 (2026-09-20).
```

## Coverage rules

Implemented identically in `check_open_items.py` and in the VS Code extension. Status precedence: ⛔/archive section → ♻️ → `[x]` → 🔮 → 🔄 → open.

- Denominator: all items except 🔮 and ⛔.
- Implemented = `[x]` **and** `Impl` evidence. A `[x]` backed only by prototype evidence is not implemented.
- A ♻️ item is never counted as implemented, whatever its evidence tag.
- Never show one "completion %" that adds `Impl` and `Proto`. If the user wants a prototype coverage number, show it on its own line and label it as prototype.

## Updating an existing v2 backlog

- Change the evidence tag, never the ID.
- A status that goes *down* (`Impl` → ♻️, `[x]` → `[ ]`) gets a one-line reason in the note, dated.
- Do not reorder items inside a module unless asked; diffs stay readable.
