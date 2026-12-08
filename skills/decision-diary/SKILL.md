---
name: decision-diary
description: Supports parameters - /decision-diary [new | append]. Condense all decisions, trade-offs, and technical choices made during a conversation into a structured diary entry and save it to the project's docs/diary/ folder. Use this skill whenever the user asks to log decisions, write a diary entry, save the session log, record what was decided, create a decision record, update the project diary, or says things like "salva il diario", "registra le decisioni", "logga quello che abbiamo fatto", "scrivi nel diario". This skill is specifically for capturing the *outcomes and reasoning* of a work session — not for generating commit messages or documentation.
license: MIT
metadata:
  author: Matteo Atzeni
  version: 1.1.0
  updated: '2026-09-18'
---
# Decision Diary

## Parameters & Execution Modes

Use the following parameters to manage diary logging:
- `new` (default): Initiates a fresh markdown diary entry file for today's session.
- `append`: Appends a section, decision, or update to today's existing diary file under the active author directory.

Condense all the important decisions, trade-offs, problems, and technical choices made during the current conversation into a structured diary entry, then save it as a markdown file in the project's `docs/diary/` folder.

## Why This Matters

When teams work on a codebase over time, the *what* is captured in Git commits and the *how* lives in the code itself — but the *why* behind decisions often evaporates. This skill creates a persistent record of the reasoning, trade-offs, and context that drove each work session. Months later, when someone asks "why did we choose X over Y?", the answer is right there in the diary.

The diary is designed for multi-person teams: each team member logs their own entries, organized by date and author, so merge conflicts are virtually impossible and the history reads like a collaborative logbook.

## When to Use

This skill is meant to be invoked **manually** at the end of a work session (or whenever the user wants to capture decisions). It is not triggered automatically.

Typical invocations:
- "save the diary" / "log the decisions"
- "write a diary entry for this session"
- "registra le decisioni" / "salva il diario"
- "record what we decided"

## Step 1: Detect Git Author

Run this command in the project root to identify the current author:

```bash
git config user.name
```

If this returns nothing, fall back to `git config --global user.name`. If both are empty, ask the user for their name.

Sanitize the username for use as a directory name: lowercase, replace spaces with hyphens, remove special characters. For example, `Matteo Atzeni` becomes `matteo-atzeni`, `m.atzeni` stays `m.atzeni`.

## Step 2: Analyze the Conversation

Review the entire conversation and extract every piece of information that fits these categories:

### What to Extract

1. **Session Overview**
   - What was the goal of this session?
   - What was the starting state and what's the ending state?

2. **Architectural Decisions**
   - Any structural choices (e.g., "chose composition over inheritance", "decided to split the monolith into two services")
   - Framework, library, or tool selections and why

3. **Trade-offs Considered**
   - Alternatives that were discussed and rejected
   - Why one approach was chosen over another
   - Known limitations of the chosen approach

4. **Problems Encountered & Solutions**
   - Bugs found and how they were fixed
   - Unexpected behaviors and their root causes
   - Workarounds applied and why

5. **Data Model & API Changes**
   - New models, fields, or relationships added/modified/removed
   - API endpoint changes (new, modified, deprecated)
   - Migration details

6. **Infrastructure & DevOps Changes**
   - Deployment configuration changes
   - CI/CD pipeline modifications
   - Environment or dependency changes

7. **Open Items & Follow-ups**
   - Things deliberately left for later
   - Known technical debt introduced
   - Questions that remain unanswered
   - One actionable task per line: these lines become backlog items (see *Working with the Open Items Tracker*)

Be thorough but concise. Capture the *decision and its reasoning*, not a transcript of the conversation. If a category has no entries for this session, omit it entirely — don't include empty sections.

## Step 3: Generate the Topic Slug

Derive a short, descriptive slug (2-4 words, hyphenated) from the main topic of the session. This becomes part of the filename.

**Examples:**
- `infrastructure-migration`
- `rabbitmq-status-tracking`
- `zone-field-refactoring`
- `api-documentation`
- `geocoding-batch-script`
- `auth-flow-implementation`

The slug should be specific enough to distinguish this entry from other sessions on the same day.

## Step 4: Write the Diary Entry

Use the current date and time to build the file path:

```
docs/diary/YYYY-MM-DD/<git-username>/HH-MM_<topic-slug>.md
```

For example: `docs/diary/2026-04-13/m.atzeni/19-46_infrastructure-migration.md`

Create any missing parent directories: on the first invocation the whole `docs/diary/` tree is created from scratch.

### Entry Template

Use this structure for the diary entry. Omit any section that has no content for this session.

```markdown
# <Topic Title>

**Date:** YYYY-MM-DD HH:MM
**Author:** <git username>
**Repository:** <repo name from the working directory>

## Summary

A 2-3 sentence overview of what this session accomplished and why it matters.

## Decisions

### <Decision Title>

**Choice:** What was decided
**Alternatives considered:** What else was on the table
**Rationale:** Why this choice was made
**Impact:** What this affects downstream

(Repeat for each significant decision)

## Trade-offs

- **<Trade-off>:** Chose X over Y because Z. Known downside: W.

## Problems & Solutions

### <Problem Title>

**Problem:** What went wrong or was unexpected
**Root cause:** Why it happened
**Solution:** How it was resolved

## Data Model & API Changes

- **<Model/Endpoint>:** Description of what changed and why

## Infrastructure Changes

- **<Component>:** Description of what changed and why

## Open Items

- [ ] <Thing left for later — with context on why>

## Files Modified

List the key files that were created or modified during this session (not exhaustive — focus on the important ones):

- `path/to/file.py` — brief description of change
```

### Writing Style Guidelines

- Write in English, regardless of the conversation language
- Use clear, declarative sentences
- Focus on *why* over *what* — the code diff already shows what changed
- Be specific: "chose PostgreSQL triggers over Django signals for audit logging because triggers can't be bypassed by raw SQL queries" is better than "changed the audit system"
- Keep technical depth appropriate — someone familiar with the project should understand the entry without reading the full conversation

## Step 5: Write the File

Write the diary entry directly with your file-writing tool — do NOT show a preview or ask for confirmation first. The entry has been carefully extracted from the conversation, so it's ready to be saved immediately. Showing a preview wastes tokens and slows down the workflow.

## Step 6: Ask for Modifications

After writing the file, confirm the path where it was saved and ask the user a brief question:

> "Diary saved to `<path>`. Want me to change anything?"

If the user requests changes, apply them directly to the file (no preview cycle — just edit and confirm). If the user is satisfied (or doesn't respond), suggest committing:

```bash
git add docs/diary/ && git commit -m "Docs: add diary entry for <topic-slug>"
```

This approach keeps the interaction lean: write first, iterate only if needed.

## Edge Cases

- **Multiple topics in one session:** If the conversation covered clearly distinct topics (e.g., first fixed a bug, then designed a new feature), create separate diary entries for each topic. Ask the user if unsure.
- **Very short session:** If there's nothing substantial to log (e.g., a quick one-line fix), keep the entry minimal — just a summary and the files modified. Don't pad it with empty categories.
- **No project open:** If there's no Git repository detected in the workspace, ask the user where to save the file.
- **Existing entry for same topic:** If a diary entry already exists for the same date/user/slug, append a numeric suffix (e.g., `19-46_infrastructure-migration-2.md`) rather than overwriting.

## Working with the Open Items Tracker

Diary entries feed the backlog kept by `open-items-tracker` and shown by the Open Items Tracker VS Code extension. Two sections are a contract:

- **`## Decisions`** — one `### <Decision Title>` per decision. The ones that change *what* the product does become ADRs in `docs/decisions/`; purely technical ones stay in the diary.
- **`## Open Items`** — one `- [ ] <task>` per line, on a single line. The extension's Inbox reads them as action items to import into the backlog.

When an open item is handled, a back-reference is appended to its line:

| Marker | Meaning |
|---|---|
| `→ RF-1.31` | Imported as, or linked to, that backlog item |
| `→ —` | Discarded: not backlog work |

**Never remove or rewrite these markers**, and don't tick the box to close an item: once it carries a marker, the backlog tracks it.

---

## File Referencing Guidelines

- **Use relative paths:** When referencing or linking to files in your outputs (such as reports, guidelines, specs, or logs), always use relative paths from the project root with standard markdown link syntax (e.g., `[settings.py](backend/settings.py)`). Never use `file:///` URIs or absolute filesystem paths, as they are non-portable and break across different machines.
