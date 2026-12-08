# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-09-18
### Added
- **Working with the Open Items Tracker** section: the Key Decisions and Action Items sections as a contract (fixed table columns, one task per row), the `→ RF-x` / `→ —` back-references written into the Status cell, and the rule never to remove them.

## [1.1.0] - 2026-09-17
### Added
- **Detect Changed Decisions** workflow step: decisions that change an earlier one carry `*(modifica: …, call YYYY-MM-DD)*`, and contradictions with the signed proposal are called out.

### Changed
- One top-level bullet per decision in `Key Decisions Made` (each becomes one ADR in `open-items-tracker` v2); open questions go to notes/action items, not decisions.
- **Align Backlog** step now points to `open-items-tracker update` (decision register + conflict matrix) and recommends committing minutes, ADRs and backlog together.

## [1.0.1] - 2026-08-05
### Fixed
- Removed angle brackets from `description` frontmatter so `quick_validate` passes (`YYYY-MM-DD_slug.md`).

## [1.0.0] - 2026-07-02
### Added
- Initial release of the skill.
- Standardized metadata in SKILL.md.
