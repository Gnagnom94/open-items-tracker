import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildRegister } from '../decisions';
import { parseDocument } from '../parser';
import {
  assertCanDeleteItem,
  assertRelativeLinksValid,
  assertValidDecisionMutation,
  assertValidInboxOperation,
  assertValidItemUpdate,
  validateBacklogWorkspace,
} from '../antigravity/skillRulesValidator';
import type { InboxEntry } from '../shared/types';

suite('Skill Rules Validator & Fail-Fast Guardrails Test Suite', () => {
  let tmpDir: string;
  const sep = ' \u2014 ';

  setup(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-validator-test-'));
    fs.mkdirSync(path.join(tmpDir, 'src', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'demo'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'docs', 'decisions'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'auth', 'jwt.ts'), 'export const jwt = true;\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'demo', 'login-mock.html'), '<html></html>\n', 'utf8');
  });

  teardown(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('validateBacklogWorkspace detects Schema v2 violations, relocation hints, and ADR register errors', () => {
    const backlogPath = path.join(tmpDir, 'docs', 'open-items.md');
    fs.writeFileSync(backlogPath, [
      '<!-- open-items-schema: v2 -->',
      '# Backlog',
      '',
      '## Core',
      `- [x] ~~**RF-1.1: Bad checked spec**~~${sep}\`Spec\` · ADR-0001`,
      `- [ ] **RF-1.1: Duplicate ID in proto**${sep}\`Impl\` · [mock](demo/login-mock.html)`,
      `- [ ] **RF-1.2: Broken link with relocation**${sep}\`Spec\` · [jwt](old/jwt.ts)`,
      `- [ ] **RF-1.3: Governed by superseded**${sep}\`Spec\` · ADR-0001`,
      `- [ ] \u267B\uFE0F **RF-1.4: Rework missing arrow and delta**${sep}\`Impl\` · ADR-0002 · [jwt](src/auth/jwt.ts) — plain note`,
    ].join('\n'), 'utf8');

    const adr1Content = [
      '---',
      'id: ADR-0001',
      'title: Legacy Auth',
      'status: superseded',
      'date: 2026-10-01',
      'superseded_by: ADR-0002',
      '---',
      '## Decisione',
      'Old auth.',
    ].join('\n');

    const adr2Content = [
      '---',
      'id: ADR-0002',
      'title: Orphan Superseded',
      'status: superseded',
      'date: 2026-10-02',
      '---',
      '## Decisione',
      'Orphan.',
    ].join('\n');

    const report = validateBacklogWorkspace({
      workspaceRoot: tmpDir,
      backlogPath,
      decisionFiles: [
        { path: 'docs/decisions/ADR-0001-legacy.md', content: adr1Content },
        { path: 'docs/decisions/ADR-0002-orphan.md', content: adr2Content },
      ],
    });

    assert.strictEqual(report.ok, false);
    const codes = new Set(report.findings.map(f => f.code));
    assert.ok(codes.has('CHECKED_NOT_IMPL'));
    assert.ok(codes.has('DUP_ID'));
    assert.ok(codes.has('IMPL_IN_PROTO'));
    assert.ok(codes.has('BROKEN_LINK'));
    assert.ok(codes.has('SUPERSEDED_GOVERNANCE'));
    assert.ok(codes.has('REWORK_NO_ARROW'));
    assert.ok(codes.has('REWORK_NO_DELTA'));
    assert.ok(codes.has('ADR_LEGACY_FIELD'));
    assert.ok(codes.has('ADR_SUPERSEDED_ORPHAN'));

    const brokenFinding = report.findings.find(f => f.code === 'BROKEN_LINK');
    assert.ok(brokenFinding?.suggestion?.includes('src/auth/jwt.ts'));
  });

  test('Fail-Fast item guardrails enforce relative links, Impl proof, superseded rework, and downgrade reason', () => {
    assert.throws(
      () => assertRelativeLinksValid(tmpDir, 'See [abs](file:///etc/passwd)'),
      /NON_RELATIVE_LINK/
    );
    assert.throws(
      () => assertRelativeLinksValid(tmpDir, 'See [missing](src/nope.ts)'),
      /BROKEN_LINK/
    );
    assert.doesNotThrow(() => assertRelativeLinksValid(tmpDir, 'See [jwt](src/auth/jwt.ts#L1)'));

    const backlogPath = path.join(tmpDir, 'docs', 'open-items.md');
    fs.writeFileSync(backlogPath, [
      '<!-- open-items-schema: v2 -->',
      '## Core',
      `- [ ] **RF-1.1: Open spec**${sep}\`Spec\``,
      `- [x] ~~**RF-1.2: Done under old ADR**~~${sep}\`Impl\` · ADR-0001 · done (2026-10-01). [jwt](src/auth/jwt.ts)`,
    ].join('\n'), 'utf8');

    const doc = parseDocument(fs.readFileSync(backlogPath, 'utf8'), backlogPath);
    const openItem = doc.modules[0].items[0];
    const doneItem = doc.modules[0].items[1];

    const register = buildRegister(
      [
        {
          path: 'docs/decisions/ADR-0001.md',
          content: '---\nid: ADR-0001\ntitle: Old\nstatus: superseded\n---\n## Decisione\nOld\n',
        },
        {
          path: 'docs/decisions/ADR-0002.md',
          content: '---\nid: ADR-0002\ntitle: New\nstatus: accepted\nsupersedes: [ADR-0001]\n---\n## Decisione\nNew\n',
        },
      ],
      doc.modules,
      'docs/decisions'
    );

    // 1. Marking done without Impl
    assert.throws(
      () => assertValidItemUpdate({
        workspaceRoot: tmpDir,
        schemaVersion: 2,
        currentItem: openItem,
        register,
        nextStatus: 'done',
      }),
      /CHECKED_NOT_IMPL/
    );

    // 2. Impl without resolving link
    assert.throws(
      () => assertValidItemUpdate({
        workspaceRoot: tmpDir,
        schemaVersion: 2,
        currentItem: openItem,
        register,
        nextEvidence: 'Impl',
      }),
      /IMPL_NO_EVIDENCE/
    );

    // 3. Impl pointing only into prototype directory
    assert.throws(
      () => assertValidItemUpdate({
        workspaceRoot: tmpDir,
        schemaVersion: 2,
        currentItem: openItem,
        register,
        nextEvidence: 'Impl',
        nextNote: 'Mock only in [mock](demo/login-mock.html)',
      }),
      /IMPL_IN_PROTO/
    );

    // 4. Valid Impl with resolving product link succeeds
    assert.doesNotThrow(() => assertValidItemUpdate({
      workspaceRoot: tmpDir,
      schemaVersion: 2,
      currentItem: openItem,
      register,
      nextStatus: 'done',
      nextEvidence: 'Impl',
      nextNote: 'Implemented in [jwt.ts](src/auth/jwt.ts)',
    }));

    // 5. Never reopen built item governed by superseded ADR as plain 'open'
    assert.throws(
      () => assertValidItemUpdate({
        workspaceRoot: tmpDir,
        schemaVersion: 2,
        currentItem: doneItem,
        register,
        nextStatus: 'open',
        nextNote: 'Trying to reopen',
      }),
      /NEVER_REOPEN_SUPERSEDED/
    );

    // 6. Downgrading done item without note explanation fails
    const doneActiveItem = { ...doneItem, adrRefs: ['ADR-0002'] };
    assert.throws(
      () => assertValidItemUpdate({
        workspaceRoot: tmpDir,
        schemaVersion: 2,
        currentItem: doneActiveItem,
        register,
        nextStatus: 'partial',
        nextNote: '',
      }),
      /DOWNGRADE_NEEDS_REASON/
    );

    // 7. Deleting tracked v2 item fails unless archived or forceDelete=true
    assert.throws(() => assertCanDeleteItem(2, openItem, false), /ARCHIVE_INSTEAD_OF_DELETE/);
    assert.doesNotThrow(() => assertCanDeleteItem(2, openItem, true));
  });

  test('Fail-Fast decision and inbox guardrails block immutable ADR edits and duplicate imports', () => {
    const doc = parseDocument('<!-- open-items-schema: v2 -->\n## Core\n', 'open-items.md');
    const register = buildRegister(
      [
        {
          path: 'docs/decisions/ADR-0001.md',
          content: '---\nid: ADR-0001\ntitle: Accepted ADR\nstatus: accepted\n---\n## Decisione\nKeep REST.\n',
        },
      ],
      doc.modules,
      'docs/decisions'
    );
    const accepted = register.decisions[0];

    assert.throws(
      () => assertValidDecisionMutation({
        workspaceRoot: tmpDir,
        register,
        action: 'update_section',
        targetDecision: accepted,
        section: 'decision',
      }),
      /IMMUTABLE_ACCEPTED_DECISION/
    );

    assert.throws(
      () => assertValidDecisionMutation({
        workspaceRoot: tmpDir,
        register,
        action: 'update_field',
        targetDecision: accepted,
        field: 'status',
        value: 'superseded',
      }),
      /ADR_SUPERSEDED_ORPHAN/
    );

    assert.throws(
      () => assertValidDecisionMutation({
        workspaceRoot: tmpDir,
        register,
        action: 'update_field',
        targetDecision: accepted,
        field: 'superseded_by',
        value: 'ADR-0002',
      }),
      /ADR_DERIVED_FIELD/
    );

    const similarEntry: InboxEntry = {
      key: 'docs/calls/c.md::line',
      kind: 'call',
      text: 'Implementare autenticazione JWT',
      sourcePath: 'docs/calls/c.md',
      sourceLabel: 'c.md',
      line: 10,
      rawLine: '| Implementare autenticazione JWT | M | High | | Pending |',
      discarded: false,
      similarItemId: 'RF-1.1',
      similarity: 0.85,
    };

    assert.throws(
      () => assertValidInboxOperation(similarEntry, 'import', false),
      /POSSIBLE_DUPLICATE_IMPORT/
    );
    assert.doesNotThrow(() => assertValidInboxOperation(similarEntry, 'import', true));

    assert.throws(
      () => assertValidInboxOperation({ ...similarEntry, linkedItemId: 'RF-1.1' }, 'link'),
      /INBOX_ALREADY_HANDLED/
    );
    assert.throws(
      () => assertValidInboxOperation({ ...similarEntry, discarded: true }, 'discard'),
      /INBOX_ALREADY_DISCARDED/
    );
  });
});
