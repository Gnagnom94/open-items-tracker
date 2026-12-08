---
name: call-analyzer
description: Supports parameters - /call-analyzer [summary | actions]. Reorganizes meeting transcripts, calls, and alignment notes into structured summaries, actions, and decisions, saving them in docs/calls/ using the format YYYY-MM-DD_slug.md. Use this skill whenever the user provides a transcript of a call, wants to synthesize meeting notes, or asks to extract action items from a call.
license: MIT
metadata:
  author: Matteo Atzeni
  version: 1.2.0
  updated: '2026-09-18'
---
# Call Analyzer

## Parameters & Execution Modes

Use the following parameters to adjust transcription summarization:
- `summary`: Generates only the narrative executive summary of the meeting.
- `actions` (default): Generates the full call minutes document, including decisions and the detailed action items table.

This skill automates the extraction of decisions, action items, and structured meeting minutes from raw call transcripts or customer alignment notes, saving files directly to `docs/calls/`.

---

## 1. File Naming Convention
Every meeting report must follow this naming convention:
```
docs/calls/YYYY-MM-DD_<subject-slug>.md
```
Example: `docs/calls/2026-06-25_kickoff-ticketing-system.md`

---

## 2. Structured Call Report Template
The generated document must use the following layout:

```markdown
# Call Minutes: [Meeting Title / Subject]

**Date:** YYYY-MM-DD
**Attendees:** [List of attendees]
**Author:** [Agent name or user name]

## 1. Executive Summary
[A concise 1-2 paragraph overview of the meeting, major topics discussed, and the overall purpose.]

## 2. Key Decisions Made
- **[Decision 1]**: Details on what was agreed upon and the underlying rationale.
- **[Decision 2]**: Details... *(modifica: [earlier decision], call YYYY-MM-DD)*

## 3. Action Items
A clear table of tasks, ownership, priority, and target completion dates arising from the call:

| Task / Action | Owner | Priority | Due Date | Status |
|---|---|---|---|---|
| [Implement API endpoint...] | [Backend Team] | High | [2026-07-10] | Pending |
| [Update login screen UI...] | [Frontend Team] | Medium | [2026-07-15] | Pending |

## 4. Notes & Follow-up Meetings
[Any additional context, outstanding questions, or scheduling details for the next alignment meeting.]
```

---

## 3. Operational Workflow
1. **Analyze Transcript**: Review the raw transcript or notes provided by the user. Filter out conversational noise, filler words, or irrelevant digressions.
2. **Extract Information**: Identify:
   - Key decisions and agreements. One top-level bullet per decision — `open-items-tracker` turns each bullet into one ADR, so don't merge unrelated choices into a single bullet.
   - Action items, who is assigned, and any stated deadlines.
   - Open questions and pending documents: put them in section 4 or in the action items, **not** in Key Decisions. A question is not a decision.
3. **Detect Changed Decisions**: Skim the `## 2. Key Decisions Made` sections of earlier minutes in `docs/calls/` (and `docs/decisions/README.md` if it exists). When a decision in this call changes, narrows, or reverses an earlier one, append `*(modifica: <earlier decision>, call YYYY-MM-DD)*` to the bullet. When it contradicts the signed proposal, say so explicitly. These markers are what lets the backlog find work that must be redone instead of silently keeping it "done".
4. **Write Report**: Generate the markdown report formatted using the template inside `docs/calls/YYYY-MM-DD_<slug>.md`.
5. **Align Backlog**: Advise the user to run `open-items-tracker update` on the new minutes. It registers the decisions as ADRs in `docs/decisions/`, runs the conflict matrix against existing items (marking superseded work as ♻️ rework), and adds the action items. Recommend committing minutes, ADRs and backlog **in the same commit** — drift starts the first time a call is analysed without updating the register.

---

## 4. Working with the Open Items Tracker

The minutes are read by `open-items-tracker` and by the Open Items Tracker VS Code extension, so two sections are a contract:

- **`## 2. Key Decisions Made`** — one top-level bullet per decision; each becomes one ADR in `docs/decisions/`.
- **`## 3. Action Items`** — the extension's Inbox reads this table. Keep the five columns in this order: *Task / Action*, *Owner*, *Priority*, *Due Date*, *Status*. One task per row; the task is the first cell.

When an action item is handled, a back-reference is appended to its **Status** cell:

| Marker | Meaning |
|---|---|
| `→ RF-1.31` | Imported as, or linked to, that backlog item |
| `→ —` | Discarded: not backlog work (typically a task owned by the client) |

**Never remove or rewrite these markers** when updating minutes — they are what stops the same task from being imported twice. To mark a task complete, change the status text (`Completed`) and keep the marker: `Completed → RF-1.31`.

Keep file names `YYYY-MM-DD_<slug>.md`: the date in the name is how each action item gets its date in the Inbox.

---

## File Referencing Guidelines

- **Use relative paths:** When referencing or linking to files in your outputs (such as reports, guidelines, specs, or logs), always use relative paths from the project root with standard markdown link syntax (e.g., `[settings.py](backend/settings.py)`). Never use `file:///` URIs or absolute filesystem paths, as they are non-portable and break across different machines.
