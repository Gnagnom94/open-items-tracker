// ── Multi-file transactions ──────────────────────────────────────────────────
// Actions such as "import this action item" or "supersede this decision" touch
// several files at once: the backlog, one or more ADR files, the register index,
// a call minutes document. A transaction stages those writes, applies them
// together, and remembers what each file looked like before — so the whole
// action can be undone in one step.
//
// Pure: the actual reading and writing is done by an injected FileStore, which
// the extension host implements on top of fs and VS Code documents.

export interface FileStore {
  /** Current content, or undefined when the file does not exist. */
  read(path: string): string | undefined;
  write(path: string, content: string): void | Thenable<void>;
  remove(path: string): void | Thenable<void>;
}

export interface CommittedTransaction {
  label: string;
  /** Files actually changed, in the order they were written. */
  files: string[];
  /** True while every file still holds exactly what this transaction wrote. */
  isCurrent(): boolean;
  /** Restore every file to its state before the transaction; delete files it created. */
  revert(): Promise<void>;
}

/**
 * Same text, ignoring line endings: an editor may store what we wrote with its
 * own end-of-line sequence (CRLF on Windows), which is not a change.
 */
export function sameText(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) { return a === b; }
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

export class Transaction {
  private readonly before = new Map<string, string | undefined>();
  private readonly after = new Map<string, string>();

  constructor(private readonly store: FileStore, public label: string) {}

  /** Content as this transaction sees it: staged write first, then the store. */
  read(path: string): string | undefined {
    return this.after.has(path) ? this.after.get(path) : this.store.read(path);
  }

  write(path: string, content: string): void {
    if (!this.before.has(path)) { this.before.set(path, this.store.read(path)); }
    this.after.set(path, content);
  }

  /** Stage a change computed from the current content. Missing files are skipped. */
  update(path: string, fn: (content: string) => string): void {
    const current = this.read(path);
    if (current === undefined) { return; }
    this.write(path, fn(current));
  }

  /** Paths staged so far (created or modified). */
  get staged(): string[] {
    return [...this.after.keys()];
  }

  /**
   * Apply the staged writes. Writes that would not change a file are dropped.
   * Returns undefined when nothing changed.
   */
  async commit(): Promise<CommittedTransaction | undefined> {
    const changed: string[] = [];
    for (const [path, content] of this.after) {
      if (this.before.get(path) === content) { continue; }
      await this.store.write(path, content);
      changed.push(path);
    }
    if (changed.length === 0) { return undefined; }

    const store = this.store;
    const before = new Map(changed.map(p => [p, this.before.get(p)]));
    const after = new Map(changed.map(p => [p, this.after.get(p)!]));
    return {
      label: this.label,
      files: changed,
      isCurrent: () => changed.every(p => sameText(store.read(p), after.get(p))),
      revert: async () => {
        for (const path of [...changed].reverse()) {
          const original = before.get(path);
          if (original === undefined) { await store.remove(path); }
          else { await store.write(path, original); }
        }
      },
    };
  }
}
