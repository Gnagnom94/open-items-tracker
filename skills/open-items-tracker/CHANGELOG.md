# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.1] - 2026-09-18

### Changed
- **Action items have three outcomes**, all written into the source line: imported (`→ RF-1.31`), linked to an existing item (`→ RF-4.12`), or discarded (`→ —`) when they are not backlog work — typically tasks owned by the client. Rows carrying `→ —` are skipped like imported ones.
- **The register index no longer has an "Items" column.** It depends only on the ADR files, so editing a backlog item can never make it stale; governed items are shown by the extension. `--write-index` output is still byte-identical to the extension's.
- The extension section describes 0.7.0: parsed and editable ADR view (panel and default editor for `decisions/ADR-*.md`), item ⋯ menu, full inbox, transactional multi-file actions. A generated index is also refreshed when an ADR is saved by hand.

## [2.1.0] - 2026-09-17

### Changed
- **Slimmer ADR format.** `superseded_by` and `affects` are gone: only `supersedes` is written by hand, and the inverse link, the governed items and the index are derived. One decision change is now one edit instead of four, which is what makes a register of fifty files maintainable. `check_open_items.py` warns (`ADR_LEGACY_FIELD`) when it finds the old fields and ignores them.
- **Step 6 covers call and diary action items**, not just diary open items: the backlog is the only to-do list, and importing writes a `→ <ID>` back-reference into the source row so nothing is imported twice.
- Metrics and status precedence match the Open Items Tracker VS Code extension exactly; ADR references are read only from an item's metadata segment, so an ADR merely mentioned in a note no longer counts as a reference.
- Register checks replaced: `ADR_ASYMMETRIC`, `ADR_AFFECTS_UNKNOWN` and `ADR_AFFECTS_UNLINKED` are gone (nothing left to keep symmetric); added `ADR_STALE_STATUS` (accepted while superseded), `ADR_GOVERNS_NOTHING` and `ADR_LEGACY_FIELD`.
- Archived items no longer count as governed by a decision.

### Added
- **`--write-index`**: regenerates `docs/decisions/README.md` from the ADR files, byte-identical to the one the VS Code extension writes.
- SKILL.md section on the extension (≥ 0.6.0): Decisions tab, Inbox tab, and when to prefer the extension over the skill.

## [2.0.0] - 2026-09-17

### Added
- **Decision register** (`docs/decisions/`, one ADR per decision with flat frontmatter: `status`, `date`, `source`, `supersedes`/`superseded_by`, `affects`, `scope_change`). Superseded decisions are kept, never deleted. See `references/decision-register.md`.
- **Evidence tags** on every item: `Impl` (product), `Proto` (prototype/demo only), `Spec`, `TBD`.
- **Lifecycle markers** ♻️ rework (built under a superseded decision, with `ADR-old → ADR-new` and an `Oggi → Target` delta) and ⛔ obsolete/absorbed, plus a 🗄️ archive section.
- **`reconcile` mode**: full realignment of a drifted or v1 backlog — mechanical relinking, register build, conflict matrix, evidence re-verification. See `references/reconcile-playbook.md`.
- **`check` mode** and `scripts/check_open_items.py` (stdlib only): broken links with relocation suggestions and shared-prefix detection, checkbox/evidence consistency, `Impl` pointing only at prototype dirs, unknown or superseded governing ADRs, rework completeness, duplicate IDs, register symmetry, metrics; `--json`; non-zero exit on errors for CI/pre-commit.
- **Conflict matrix** step: new decisions are classified against existing items (`supersedes`, `narrows`, `extends`, `coexists`); partial overlaps are always asked, never guessed.
- **Scope-change flag** when a call decision contradicts a signed/contractual document.
- `references/backlog-format-v2.md`: item grammar (shared with the Open Items Tracker VS Code extension ≥ 0.5.0), header, legend, structural rules, examples for every state.
- Validator metrics use the same status precedence and coverage rules as the extension, so both report identical numbers.

### Changed
- **BREAKING — backlog format v2** (`<!-- open-items-schema: v2 -->`). `[x]` now means *implemented in the product and verified*; prototype-only work is `[ ]` + `Proto`. Existing v1 backlogs must go through `reconcile`; `update` on a v1 backlog stops and proposes it.
- Metrics are split by evidence; a single completion percentage mixing product and prototype is no longer reported. No metrics table is written into the backlog: the extension computes coverage live.
- The confirmation step highlights status downgrades (`[x]` → `Proto`, `[x]` → ♻️) with one-line reasons.
- Backlog discovery also finds `docs/open-items.md` and other `docs/**/open-items*.md` instead of creating a duplicate.
- Decision sources are explicit: call minutes (`## Key Decisions Made`), diary (`## Decisions`), conversation — walked chronologically.

## [1.0.0] - 2026-07-02
### Added
- Initial release of the skill.
- Standardized metadata in SKILL.md.
