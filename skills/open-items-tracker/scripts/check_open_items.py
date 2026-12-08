#!/usr/bin/env python3
"""Validate an open-items backlog (schema v2) against the codebase and the decision register.

Stdlib only. Exit code 0 when there are no errors, 1 otherwise, 2 on usage problems.

Usage:
    python check_open_items.py --repo-path <project-root>
    python check_open_items.py --repo-path . --backlog docs/open-items.md --decisions docs/decisions --json
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import quote, unquote

SCHEMA_MARKER = "<!-- open-items-schema: v2 -->"
BACKLOG_CANDIDATES = ["docs/releases/open-items.md", "docs/open-items.md"]
SKIP_DIRS = {".git", "node_modules", "dist", "build", "__pycache__", ".venv", "venv", "env", ".next", ".nuxt", "coverage", ".pytest_cache", ".mypy_cache"}

ITEM_RE = re.compile(r"^\s*-\s\[(?P<box>[ xX])\]\s(?P<body>.*)$")
ID_RE = re.compile(r"\*\*(?:~~)?(?P<id>[A-Z]+(?:-[A-Z0-9]+)*-\d+(?:\.\d+)*)\s*:")
TITLE_RE = re.compile(r"\*\*(?:~~)?(?P<title>[^*]+?)(?:~~)?\*\*")
EVIDENCE_RE = re.compile(r"`(Impl|Proto|Spec|TBD)`")
ADR_RE = re.compile(r"\bADR-\d{4}\b")
ARROW_RE = re.compile(r"\b(ADR-\d{4})\s*(?:→|->)\s*(ADR-\d{4})\b")
LINK_RE = re.compile(r"\[[^\]]*\]\((?P<target><[^>]+>|[^)\s]+)\)")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")

MARK_PARTIAL, MARK_REWORK, MARK_FUTURE, MARK_ARCHIVED = "🔄", "♻️", "🔮", "⛔"


@dataclass
class Item:
    line: int
    checked: bool
    item_id: str | None
    title: str
    evidence: str | None
    markers: set[str]
    adrs: list[str]
    arrows: list[tuple[str, str]]
    links: list[str]
    struck: bool
    in_archive: bool
    raw: str

    @property
    def label(self) -> str:
        return self.item_id or self.title[:50]

    @property
    def governing_adrs(self) -> list[str]:
        left = {a for a, _ in self.arrows}
        return [a for a in dict.fromkeys(self.adrs) if a not in left]


@dataclass
class Adr:
    adr_id: str
    path: Path
    fields: dict[str, str | list[str]] = field(default_factory=dict)
    # Derived, never stored in the file: see `derive_links`.
    superseded_by: list[str] = field(default_factory=list)
    governs: list[str] = field(default_factory=list)
    moved_away: list[str] = field(default_factory=list)

    def get_list(self, key: str) -> list[str]:
        value = self.fields.get(key, [])
        return value if isinstance(value, list) else [value] if value else []

    @property
    def status(self) -> str:
        value = self.fields.get("status", "")
        return value.strip().lower() if isinstance(value, str) else ""

    @property
    def title(self) -> str:
        value = self.fields.get("title", "")
        return value if isinstance(value, str) and value else self.adr_id

    @property
    def date(self) -> str:
        value = self.fields.get("date", "")
        return value if isinstance(value, str) else ""


def derive_links(register: dict[str, Adr], items: list[Item]) -> None:
    """Fill in the inverse of `supersedes` and the items each decision governs."""
    for adr in register.values():
        adr.superseded_by.clear()
        adr.governs.clear()
        adr.moved_away.clear()
    for adr in register.values():
        for old in adr.get_list("supersedes"):
            if old in register:
                register[old].superseded_by.append(adr.adr_id)
    for item in items:
        if item.in_archive or MARK_ARCHIVED in item.markers:
            continue
        left = {a for a, _ in item.arrows}
        for ref in dict.fromkeys(item.adrs):
            adr = register.get(ref)
            if adr is None:
                continue
            (adr.moved_away if ref in left else adr.governs).append(item.label)


@dataclass
class Finding:
    level: str  # error | warning
    code: str
    message: str
    line: int | None = None
    suggestion: str | None = None


# ----------------------------------------------------------------------------- parsing

EVIDENCE_SEG_RE = re.compile(r"^`(?:Impl|Proto|Spec|TBD)`$")
ADR_SEG_RE = re.compile(r"^ADR-\d{4}(?:\s*(?:→|->|,)\s*ADR-\d{4})*$")
DONE_SEG_RE = re.compile(r"^done\s*\(\d{4}-\d{2}-\d{2}\)\.?(?:\s|$)")


def metadata_part(body: str) -> str:
    """
    The metadata segments of an item line — evidence, ADR references, `done (date).` —
    stopping at the first free-text segment, exactly like the VS Code extension.
    An `ADR-0015` merely mentioned in the note is not a reference.
    """
    if " — " not in body:
        return ""
    tail = body.split(" — ", 1)[1].strip()
    kept: list[str] = []
    for segment in tail.split(" · "):
        seg = segment.strip()
        if EVIDENCE_SEG_RE.match(seg) or ADR_SEG_RE.match(seg):
            kept.append(seg)
            continue
        if DONE_SEG_RE.match(seg):
            kept.append(seg.split(".")[0])
        break
    return " · ".join(kept)


def parse_backlog(path: Path) -> tuple[list[Item], bool]:
    text = path.read_text(encoding="utf-8")
    is_v2 = SCHEMA_MARKER in text
    items: list[Item] = []
    in_archive = False
    in_fence = False
    for number, line in enumerate(text.splitlines(), start=1):
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        heading = HEADING_RE.match(line)
        if heading and len(heading.group(1)) <= 2:
            in_archive = "🗄" in heading.group(2)
            continue
        match = ITEM_RE.match(line)
        if not match:
            continue
        body = match.group("body")
        id_match = ID_RE.search(body)
        title_match = TITLE_RE.search(body)
        markers = {m for m in (MARK_PARTIAL, MARK_REWORK, MARK_FUTURE, MARK_ARCHIVED) if m in body}
        # "♻" without variation selector is also accepted
        if "♻" in body:
            markers.add(MARK_REWORK)
        meta = metadata_part(body)
        items.append(Item(
            line=number,
            checked=match.group("box").lower() == "x",
            item_id=id_match.group("id") if id_match else None,
            title=title_match.group("title").strip() if title_match else body[:60],
            evidence=(EVIDENCE_RE.search(meta).group(1) if EVIDENCE_RE.search(meta) else None),
            markers=markers,
            adrs=ADR_RE.findall(meta),
            arrows=ARROW_RE.findall(meta),
            links=[m.group("target").strip("<>") for m in LINK_RE.finditer(body)],
            struck="~~**" in body or "**~~" in body,
            in_archive=in_archive,
            raw=line,
        ))
    return items, is_v2


def parse_frontmatter(text: str) -> dict[str, str | list[str]]:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end == -1:
        return {}
    fields: dict[str, str | list[str]] = {}
    for line in text[3:end].splitlines():
        if ":" not in line or line.lstrip().startswith("#"):
            continue
        key, _, value = line.partition(":")
        value = value.strip().strip("'\"")
        if value.startswith("[") and value.endswith("]"):
            fields[key.strip()] = [v.strip().strip("'\"") for v in value[1:-1].split(",") if v.strip()]
        else:
            fields[key.strip()] = value
    return fields


def load_register(decisions_dir: Path) -> dict[str, Adr]:
    register: dict[str, Adr] = {}
    if not decisions_dir.is_dir():
        return register
    for path in sorted(decisions_dir.glob("ADR-*.md")):
        fields = parse_frontmatter(path.read_text(encoding="utf-8"))
        name_id = re.match(r"(ADR-\d{4})", path.name)
        adr_id = str(fields.get("id") or (name_id.group(1) if name_id else path.stem))
        register[adr_id] = Adr(adr_id, path, fields)
    return register


# ----------------------------------------------------------------------------- repo index

def build_file_index(repo: Path) -> dict[str, list[str]]:
    index: dict[str, list[str]] = defaultdict(list)
    for root, dirs, files in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            rel = Path(root, name).relative_to(repo).as_posix()
            index[name].append(rel)
    return index


def resolve_link(repo: Path, target: str) -> str | None:
    """Return the repo-relative path a link points to, or None if it is not a local file link."""
    if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("#"):
        return None
    path = unquote(target.split("#", 1)[0])
    while path.startswith("./"):
        path = path[2:]
    return path or None


def suggest_relocation(rel: str, index: dict[str, list[str]]) -> list[str]:
    parts = rel.split("/")
    candidates = index.get(parts[-1], [])
    if not candidates:
        return []
    best, best_score = [], 0
    for candidate in candidates:
        cparts = candidate.split("/")
        score = 0
        while score < min(len(parts), len(cparts)) and parts[-1 - score] == cparts[-1 - score]:
            score += 1
        if score > best_score:
            best, best_score = [candidate], score
        elif score == best_score:
            best.append(candidate)
    return best


# ----------------------------------------------------------------------------- checks

def check(repo: Path, backlog: Path, decisions_dir: Path, proto_dirs: list[str]) -> tuple[list[Finding], dict, list[Item], dict[str, Adr]]:
    items, is_v2 = parse_backlog(backlog)
    register = load_register(decisions_dir)
    derive_links(register, items)
    index = build_file_index(repo)
    findings: list[Finding] = []

    def add(level: str, code: str, message: str, line: int | None = None, suggestion: str | None = None) -> None:
        findings.append(Finding(level, code, message, line, suggestion))

    if not is_v2:
        add("warning", "SCHEMA", f"{backlog.name} has no '{SCHEMA_MARKER}' marker: v1 backlog. Run the skill in 'reconcile' mode. Evidence/ADR rules are reported as warnings.")
    strict = "error" if is_v2 else "warning"

    # duplicate ids
    for item_id, count in Counter(i.item_id for i in items if i.item_id).items():
        if count > 1:
            lines = ", ".join(str(i.line) for i in items if i.item_id == item_id)
            add("error", "DUP_ID", f"{item_id} appears {count} times (lines {lines}).")

    broken_prefixes: Counter[str] = Counter()
    proto_prefixes = tuple(p.rstrip("/") + "/" for p in proto_dirs)

    for item in items:
        # links
        link_states = []  # (rel, exists, is_proto)
        for target in item.links:
            rel = resolve_link(repo, target)
            if rel is None:
                continue
            exists = (repo / rel).exists()
            link_states.append((rel, exists, rel.startswith(proto_prefixes)))
            if not exists:
                candidates = suggest_relocation(rel, index)
                hint = None
                if len(candidates) == 1:
                    hint = f"moved to {candidates[0]}?"
                elif candidates:
                    hint = "candidates: " + ", ".join(candidates[:3])
                add("error", "BROKEN_LINK", f"{item.label}: link target does not exist: {rel}", item.line, hint)
                broken_prefixes["/".join(rel.split("/")[:2])] += 1

        archived = MARK_ARCHIVED in item.markers or item.in_archive
        rework = MARK_REWORK in item.markers

        # evidence
        if item.evidence is None:
            add(strict, "NO_EVIDENCE", f"{item.label}: missing evidence tag (`Impl` / `Proto` / `Spec` / `TBD`).", item.line)
        if item.checked and not archived:
            if item.evidence != "Impl":
                add(strict, "CHECKED_NOT_IMPL", f"{item.label}: [x] requires `Impl` evidence (found {item.evidence or 'none'}).", item.line)
            if rework or MARK_PARTIAL in item.markers:
                add("error", "CHECKED_INCOMPLETE", f"{item.label}: [x] cannot carry 🔄 or ♻️.", item.line)
        if item.evidence == "Impl" and not archived:
            existing = [s for s in link_states if s[1]]
            if not existing:
                add(strict, "IMPL_NO_EVIDENCE", f"{item.label}: `Impl` without any resolving link.", item.line)
            elif proto_dirs and all(s[2] for s in existing):
                add(strict, "IMPL_IN_PROTO", f"{item.label}: `Impl` but every link is under a prototype dir ({', '.join(proto_dirs)}). Should be `Proto`.", item.line)
        if item.checked and not archived and link_states and proto_dirs and all(s[2] for s in link_states if s[1]) and any(s[1] for s in link_states):
            if item.evidence != "Impl":  # already reported above for Impl
                add("warning", "DONE_IN_PROTO", f"{item.label}: marked done but evidence is only in the prototype.", item.line)

        # decisions
        if register:
            for adr_id in dict.fromkeys(item.adrs):
                if adr_id not in register:
                    add("error", "UNKNOWN_ADR", f"{item.label}: references {adr_id}, not found in the decision register.", item.line)
            if not item.adrs and not archived:
                add(strict, "NO_ADR", f"{item.label}: no governing ADR referenced.", item.line)
            governing = [a for a in item.governing_adrs if a in register]
            if governing and not archived and not rework:
                if not any(register[a].status == "accepted" for a in governing):
                    states = ", ".join(f"{a}={register[a].status or '?'}" for a in governing)
                    add("error", "SUPERSEDED_GOVERNANCE", f"{item.label}: governed only by non-accepted decisions ({states}). Mark ♻️ / ⛔ or point it to the current ADR.", item.line)
        if rework and not archived:
            if not item.arrows:
                add("error", "REWORK_NO_ARROW", f"{item.label}: ♻️ requires 'ADR-old → ADR-new'.", item.line)
            elif register:
                for _, new in item.arrows:
                    if new in register and register[new].status != "accepted":
                        add("error", "REWORK_TARGET_NOT_ACCEPTED", f"{item.label}: ♻️ target {new} is '{register[new].status}', expected 'accepted'.", item.line)
            arrows_in_text = item.raw.count("→") + item.raw.count("->")
            if arrows_in_text - len(item.arrows) < 1:
                add("warning", "REWORK_NO_DELTA", f"{item.label}: ♻️ without an 'Oggi: … → Target: …' delta.", item.line)
        if archived and not item.in_archive:
            add("warning", "ARCHIVED_OUTSIDE_ARCHIVE", f"{item.label}: ⛔ item outside the 🗄️ archive section.", item.line)

    # register consistency — only `supersedes` is stored; the inverse and the
    # governed items are derived here, exactly like the VS Code extension does.
    for adr in register.values():
        rel = adr.path.relative_to(repo).as_posix() if adr.path.is_relative_to(repo) else adr.path.as_posix()
        if adr.status not in {"proposed", "accepted", "superseded", "rejected"}:
            add("error", "ADR_BAD_STATUS", f"{adr.adr_id} ({rel}): invalid status '{adr.status}'.")
        for legacy in ("superseded_by", "affects"):
            if adr.fields.get(legacy):
                add("warning", "ADR_LEGACY_FIELD", f"{adr.adr_id}: `{legacy}` is derived since v2.0 and no longer read — delete it to avoid two sources of truth.")
        if adr.status == "superseded" and not adr.superseded_by:
            add("error", "ADR_SUPERSEDED_ORPHAN", f"{adr.adr_id}: status superseded but no decision supersedes it.")
        if adr.status == "accepted" and adr.superseded_by:
            add("error", "ADR_STALE_STATUS", f"{adr.adr_id}: still 'accepted' although {', '.join(adr.superseded_by)} supersedes it.")
        for other in adr.get_list("supersedes"):
            if other not in register:
                add("error", "ADR_UNKNOWN_REF", f"{adr.adr_id}: supersedes unknown {other}.")
        source = adr.fields.get("source")
        if isinstance(source, str) and source and not re.match(r"^[a-z]+:", source) and not (repo / unquote(source)).exists():
            add("warning", "ADR_SOURCE_MISSING", f"{adr.adr_id}: source not found: {source}")
        if adr.status == "accepted" and not adr.governs:
            add("warning", "ADR_GOVERNS_NOTHING", f"{adr.adr_id}: accepted but no backlog item references it.")

    if not register and is_v2:
        add("warning", "NO_REGISTER", "No ADR files in the decision register: decision checks skipped.")

    for prefix, count in broken_prefixes.most_common():
        if count >= 5:
            add("warning", "BROKEN_PREFIX", f"{count} broken links share the prefix '{prefix}/' — the directory was probably moved or split (e.g. prototype extracted from the product).")

    return findings, compute_metrics(items), items, register


# ----------------------------------------------------------------------------- index

def render_index(register: dict[str, Adr]) -> str:
    """
    Byte-identical to the index the Open Items Tracker VS Code extension writes.
    It depends only on the ADR files, never on the backlog, so item edits cannot
    make it stale; the items each decision governs are shown by the extension.
    """
    rows = []
    for adr in sorted(register.values(), key=lambda a: (a.date, a.adr_id), reverse=True):
        title = adr.title.replace("|", "\\|")
        source = f"`{adr.fields['source']}`" if adr.fields.get("source") else "—"
        scope = " · scope" if str(adr.fields.get("scope_change", "")).lower() == "true" else ""
        rows.append(
            f"| [{adr.adr_id}]({quote(adr.path.name)}) | {title} | {adr.status}{scope} | "
            f"{adr.date or '—'} | {source} | {', '.join(adr.get_list('supersedes')) or '—'} | "
            f"{', '.join(adr.superseded_by) or '—'} |"
        )
    return "\n".join([
        "<!-- generated by the Open Items Tracker extension — do not edit by hand -->",
        "# Decision register",
        "",
        "One file per decision. Only `supersedes` is stored; the inverse link is derived. "
        "The items each decision governs are shown in the Open Items panel.",
        "",
        "| ID | Title | Status | Date | Source | Supersedes | Superseded by |",
        "|---|---|---|---|---|---|---|",
        *rows,
        "",
    ])


def status_of(item: Item) -> str:
    """Lifecycle status. Same precedence as the Open Items Tracker VS Code extension
    (src/itemLine.ts statusOf), so both tools report identical numbers."""
    if item.in_archive or MARK_ARCHIVED in item.markers:
        return "archived"
    if MARK_REWORK in item.markers:
        return "rework"
    if item.checked:
        return "done"
    if MARK_FUTURE in item.markers:
        return "future"
    if MARK_PARTIAL in item.markers:
        return "partial"
    return "open"


def compute_metrics(items: list[Item]) -> dict:
    statuses = Counter(status_of(i) for i in items)
    counted = [i for i in items if status_of(i) not in {"future", "archived"}]
    implemented = [i for i in counted if status_of(i) == "done" and i.evidence == "Impl"]
    by_evidence = Counter(i.evidence or "none" for i in counted if status_of(i) != "rework")
    return {
        "items_total": len(items),
        "counted": len(counted),
        "implemented": len(implemented),
        "implemented_pct": round(100 * len(implemented) / len(counted)) if counted else 0,
        "partial": statuses["partial"],
        "proto_only": by_evidence.get("Proto", 0),
        "spec_only": by_evidence.get("Spec", 0),
        "tbd": by_evidence.get("TBD", 0),
        "no_evidence_tag": by_evidence.get("none", 0),
        "rework": statuses["rework"],
        "future": statuses["future"],
        "archived": statuses["archived"],
        "checked_boxes": sum(1 for i in counted if i.checked),
    }


# ----------------------------------------------------------------------------- cli

def detect_proto_dirs(repo: Path) -> list[str]:
    return [d for d in ("demo", "mockup", "mockups", "prototype", "poc") if (repo / d).is_dir()]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-path", default=".", help="Project root (default: cwd)")
    parser.add_argument("--backlog", help="Backlog path relative to repo (auto-detected)")
    parser.add_argument("--decisions", default="docs/decisions", help="Decision register dir relative to repo")
    parser.add_argument("--proto-dir", action="append", help="Prototype dir relative to repo (repeatable). Auto-detected if omitted.")
    parser.add_argument("--write-index", action="store_true", help="Regenerate <decisions>/README.md from the ADR files")
    parser.add_argument("--json", action="store_true", help="Machine-readable output")
    args = parser.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    repo = Path(args.repo_path).resolve()
    if args.backlog:
        backlog = repo / args.backlog
    else:
        backlog = next((repo / c for c in BACKLOG_CANDIDATES if (repo / c).exists()), None)
        if backlog is None:
            found = sorted(repo.glob("docs/**/open-items*.md"))
            backlog = found[0] if found else None
    if backlog is None or not backlog.exists():
        print(f"Backlog not found under {repo} (tried {', '.join(BACKLOG_CANDIDATES)}).", file=sys.stderr)
        return 2
    proto_dirs = args.proto_dir if args.proto_dir is not None else detect_proto_dirs(repo)

    decisions_dir = repo / args.decisions
    findings, metrics, _, register = check(repo, backlog, decisions_dir, proto_dirs)
    errors = [f for f in findings if f.level == "error"]
    warnings = [f for f in findings if f.level == "warning"]

    if args.write_index:
        if not decisions_dir.is_dir():
            print(f"No decision register at {args.decisions}: nothing to index.", file=sys.stderr)
            return 2
        # LF, so the file matches byte-for-byte the one the VS Code extension writes.
        (decisions_dir / "README.md").write_text(render_index(register), encoding="utf-8", newline="\n")
        if not args.json:
            print(f"Wrote {args.decisions}/README.md ({len(register)} decisions)\n")

    if args.json:
        print(json.dumps({
            "backlog": backlog.relative_to(repo).as_posix(),
            "proto_dirs": proto_dirs,
            "metrics": metrics,
            "findings": [f.__dict__ for f in findings],
        }, ensure_ascii=False, indent=2))
        return 1 if errors else 0

    print(f"Backlog:    {backlog.relative_to(repo).as_posix()}")
    print(f"Prototype:  {', '.join(proto_dirs) or '(none)'}")
    print()
    m = metrics
    print("Metrics (excluding 🔮 future and ⛔ archived)")
    print(f"  Implemented [x] Impl : {m['implemented']} / {m['counted']} ({m['implemented_pct']}%)")
    print(f"  Checked boxes        : {m['checked_boxes']}" + ("   <- differs from implemented: checkbox is not product truth" if m["checked_boxes"] != m["implemented"] else ""))
    print(f"  Partial 🔄           : {m['partial']}")
    print(f"  Prototype only       : {m['proto_only']}")
    print(f"  Spec only            : {m['spec_only']}")
    print(f"  TBD                  : {m['tbd']}")
    print(f"  Rework ♻️            : {m['rework']}")
    print(f"  No evidence tag      : {m['no_evidence_tag']}")
    print(f"  Future / Archived    : {m['future']} / {m['archived']}")
    print()

    by_code: dict[tuple[str, str], list[Finding]] = defaultdict(list)
    for f in findings:
        by_code[(f.level, f.code)].append(f)
    for (level, code), group in sorted(by_code.items(), key=lambda kv: (kv[0][0] != "error", kv[0][1])):
        print(f"{level.upper()} {code} ({len(group)})")
        for f in group[:15]:
            where = f"L{f.line}: " if f.line else ""
            hint = f"  -> {f.suggestion}" if f.suggestion else ""
            print(f"  {where}{f.message}{hint}")
        if len(group) > 15:
            print(f"  … {len(group) - 15} more (use --json for the full list)")
    print()
    print(f"{len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
