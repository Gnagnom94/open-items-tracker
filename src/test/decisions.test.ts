import * as assert from 'assert';
import {
  parseFrontmatter, parseDecision, buildRegister, formatDecisionFile, decisionFileName,
  nextDecisionId, withDecisionFields, renderIndex, DECISION_STATUSES,
  type DecisionFile,
} from '../decisions';
import { parseDocument } from '../parser';
import { SCHEMA_V2_MARKER } from '../itemLine';

function file(path: string, content: string): DecisionFile {
  return { path, content };
}

function adr(id: string, extra = '', body = ''): DecisionFile {
  return file(`docs/decisions/${id}-slug.md`, `---\nid: ${id}\ntitle: Titolo ${id}\nstatus: accepted\ndate: 2026-09-17\nsource: docs/calls/c.md\nsupersedes: []\n${extra}---\n${body}`);
}

suite('Decision register', () => {

  // ── frontmatter ────────────────────────────────────────────────────────────

  test('parseFrontmatter — fields, inline lists, quotes, comments', () => {
    const { fields, body } = parseFrontmatter(
      `---\nid: ADR-0001\ntitle: 'Quoted: title'\nsupersedes: [ADR-0002, "ADR-0003"]\nempty: []\n# comment\nnocolon\n---\n\n# Body\ntext\n`
    );
    assert.strictEqual(fields.id, 'ADR-0001');
    assert.strictEqual(fields.title, 'Quoted: title');
    assert.deepStrictEqual(fields.supersedes, ['ADR-0002', 'ADR-0003']);
    assert.deepStrictEqual(fields.empty, []);
    assert.strictEqual(fields.nocolon, undefined);
    assert.strictEqual(body, '# Body\ntext');
  });

  test('parseFrontmatter — missing or unterminated frontmatter returns the whole text', () => {
    assert.deepStrictEqual(parseFrontmatter('# Just a body'), { fields: {}, body: '# Just a body' });
    assert.deepStrictEqual(parseFrontmatter('---\nid: X\n# never closed'), { fields: {}, body: '---\nid: X\n# never closed' });
  });

  // ── single decision ────────────────────────────────────────────────────────

  test('parseDecision — complete file', () => {
    const d = parseDecision(adr('ADR-0014', 'scope_change: true\nsupersedes: ADR-0002\n'));
    assert.deepStrictEqual(
      { id: d.id, title: d.title, status: d.status, date: d.date, source: d.source, supersedes: d.supersedes, scope: d.scopeChange, issues: d.issues },
      { id: 'ADR-0014', title: 'Titolo ADR-0014', status: 'accepted', date: '2026-09-17', source: 'docs/calls/c.md', supersedes: ['ADR-0002'], scope: true, issues: [] }
    );
  });

  test('parseDecision — id from file name, title from body heading, missing fields flagged', () => {
    const d = parseDecision(file('docs/decisions/ADR-0007-x.md', '---\nfoo: bar\n---\n# ADR-0007 — Dal corpo\n'));
    assert.strictEqual(d.id, 'ADR-0007');
    assert.strictEqual(d.title, 'Dal corpo');
    assert.strictEqual(d.status, 'proposed');
    assert.deepStrictEqual(d.issues, ['Missing status: assuming `proposed`', 'Missing date']);
  });

  test('parseDecision — unknown status and no id at all', () => {
    const d = parseDecision(file('docs/decisions/nope.md', '---\nstatus: whatever\n---\n'));
    assert.strictEqual(d.status, 'proposed');
    assert.strictEqual(d.id, 'docs/decisions/nope.md');
    assert.strictEqual(d.title, 'docs/decisions/nope.md');
    assert.ok(d.issues[0].includes('Missing id'));
    assert.ok(d.issues[1].includes('Unknown status'));
  });

  test('DECISION_STATUSES — the four allowed values', () => {
    assert.deepStrictEqual([...DECISION_STATUSES], ['proposed', 'accepted', 'superseded', 'rejected']);
  });

  // ── register ───────────────────────────────────────────────────────────────

  const BACKLOG = [
    SCHEMA_V2_MARKER,
    '## M',
    '- [x] ~~**RF-1.2: Done**~~ — `Impl` · ADR-0001 · done (2026-09-17).',
    '- [ ] **RF-1.1: Rework** ♻️ — `Proto` · ADR-0002 → ADR-0014 · Oggi: a → Target: b',
    '- [ ] **RF-1.5: Ghost** — `Spec` · ADR-0099',
    '- [ ] **Senza id** — `Spec` · ADR-0014',
    '- [ ] **RF-1.6: Nessun ADR** — `Spec`',
  ].join('\n');

  function register(files: DecisionFile[]) {
    return buildRegister(files, parseDocument(BACKLOG).modules, 'docs/decisions');
  }

  test('buildRegister — derives inverse links, governed items and moved-away items', () => {
    const reg = register([
      adr('ADR-0001'),
      adr('ADR-0002', 'status: superseded\n'),
      adr('ADR-0014', 'supersedes: [ADR-0002]\n'),
    ]);
    const byId = Object.fromEntries(reg.decisions.map(d => [d.id, d]));
    assert.strictEqual(reg.dirPath, 'docs/decisions');
    assert.deepStrictEqual(byId['ADR-0002'].supersededBy, ['ADR-0014']);
    assert.deepStrictEqual(byId['ADR-0002'].movedAway, ['RF-1.1']);
    assert.deepStrictEqual(byId['ADR-0002'].governs, []);
    assert.deepStrictEqual(byId['ADR-0014'].governs, ['RF-1.1', 'Senza id']);
    assert.deepStrictEqual(byId['ADR-0001'].governs, ['RF-1.2']);
    assert.deepStrictEqual(reg.unknownRefs, { 'ADR-0099': ['RF-1.5'] });
  });

  test('buildRegister — register inconsistencies are reported per decision', () => {
    const reg = register([
      adr('ADR-0001', 'status: superseded\n'),                       // superseded, nothing supersedes it, still governs RF-1.2
      adr('ADR-0002', 'supersedes: [ADR-0404]\n'),                   // supersedes something that does not exist
      adr('ADR-0014', 'supersedes: [ADR-0002]\n'),                   // ADR-0002 is still `accepted`
    ]);
    const byId = Object.fromEntries(reg.decisions.map(d => [d.id, d]));
    assert.ok(byId['ADR-0001'].issues.some(i => i.includes('no other decision supersedes it')));
    assert.ok(byId['ADR-0001'].issues.some(i => i.includes('still governs 1 item')));
    assert.ok(byId['ADR-0002'].issues.some(i => i.includes('Supersedes unknown decision ADR-0404')));
    assert.ok(byId['ADR-0002'].issues.some(i => i.includes('Still accepted although ADR-0014')));
  });

  test('buildRegister — duplicate ids flagged, newest first', () => {
    const reg = buildRegister([
      adr('ADR-0001'),
      file('docs/decisions/ADR-0001-copy.md', '---\nid: ADR-0001\ntitle: Copia\nstatus: accepted\ndate: 2026-01-01\n---\n'),
      file('docs/decisions/ADR-0002-x.md', '---\nid: ADR-0002\ntitle: Senza data\nstatus: accepted\n---\n'),
    ], [], undefined);
    assert.deepStrictEqual(reg.decisions.map(d => d.id), ['ADR-0001', 'ADR-0001', 'ADR-0002']);
    assert.ok(reg.decisions.every(d => d.id !== 'ADR-0001' || d.issues.some(i => i.includes('Duplicate id'))));
    assert.strictEqual(reg.dirPath, undefined);
    assert.deepStrictEqual(reg.unknownRefs, {});
  });

  // ── writing ────────────────────────────────────────────────────────────────

  test('formatDecisionFile — defaults and provided content', () => {
    const minimal = formatDecisionFile({ id: 'ADR-0015', title: 'Totem con PIN', date: '2026-09-17' });
    assert.ok(minimal.startsWith('---\nid: ADR-0015\ntitle: Totem con PIN\nstatus: accepted\ndate: 2026-09-17\nsource: \nsupersedes: []\n---\n# ADR-0015 — Totem con PIN'));
    const full = formatDecisionFile({
      id: 'ADR-0016', title: 'X', status: 'proposed', date: '2026-09-18', source: 'docs/calls/c.md',
      supersedes: ['ADR-0002', 'ADR-0003'], context: 'ctx', decision: 'dec', consequences: 'cons',
    });
    assert.ok(full.includes('status: proposed'));
    assert.ok(full.includes('supersedes: [ADR-0002, ADR-0003]'));
    assert.ok(full.includes('## Contesto\nctx'));
    assert.ok(full.includes('## Decisione\ndec'));
    assert.ok(full.includes('## Conseguenze\ncons'));
    // What we write is what we read back.
    const parsed = parseDecision(file('docs/decisions/ADR-0016-x.md', full));
    assert.deepStrictEqual(parsed.supersedes, ['ADR-0002', 'ADR-0003']);
    assert.strictEqual(parsed.status, 'proposed');
  });

  test('decisionFileName — slug from accents, punctuation, length and empty titles', () => {
    assert.strictEqual(decisionFileName('ADR-0013', 'Gerarchia analitica a 4 livelli (Gruppo → CdC)'), 'ADR-0013-gerarchia-analitica-a-4-livelli-gruppo.md');
    assert.strictEqual(decisionFileName('ADR-0001', 'Però, è così!'), 'ADR-0001-pero-e-cosi.md');
    assert.strictEqual(decisionFileName('ADR-0002', '→→→'), 'ADR-0002-decisione.md');
  });

  test('nextDecisionId — empty register, gaps and non-numeric ids', () => {
    assert.strictEqual(nextDecisionId([]), 'ADR-0001');
    const reg = buildRegister([adr('ADR-0003'), adr('ADR-0014'), file('docs/decisions/weird.md', '---\nid: nope\n---\n')], []);
    assert.strictEqual(nextDecisionId(reg.decisions), 'ADR-0015');
  });

  test('withDecisionFields — updates status, adds supersedes, inserts missing fields', () => {
    const original = adr('ADR-0002').content;
    const superseded = withDecisionFields(original, { status: 'superseded', addSupersedes: 'ADR-0001' });
    assert.ok(superseded.includes('status: superseded'));
    assert.ok(superseded.includes('supersedes: [ADR-0001]'));
    assert.ok(superseded.includes('title: Titolo ADR-0002'), 'body and other fields untouched');

    const again = withDecisionFields(superseded, { addSupersedes: 'ADR-0001' });
    assert.strictEqual(again, superseded, 'adding the same id twice is a no-op');
    assert.ok(withDecisionFields(superseded, { addSupersedes: 'ADR-0007' }).includes('supersedes: [ADR-0001, ADR-0007]'));

    const bare = '---\nid: ADR-0009\n---\nbody';
    const filled = withDecisionFields(bare, { status: 'rejected', addSupersedes: 'ADR-0001' });
    assert.ok(filled.includes('status: rejected'));
    assert.ok(filled.includes('supersedes: [ADR-0001]'));
    assert.ok(filled.endsWith('---\nbody'));
  });

  test('withDecisionFields — files without usable frontmatter are returned untouched', () => {
    assert.strictEqual(withDecisionFields('# No frontmatter', { status: 'accepted' }), '# No frontmatter');
    assert.strictEqual(withDecisionFields('---\nid: X\nnever closed', { status: 'accepted' }), '---\nid: X\nnever closed');
  });

  test('buildRegister — an item referencing the same decision twice counts once', () => {
    const reg = buildRegister([adr('ADR-0001')], parseDocument([
      SCHEMA_V2_MARKER, '## M', '- [ ] **RF-1.1: Doppio** — `Spec` · ADR-0001 · ADR-0001',
    ].join('\n')).modules);
    assert.deepStrictEqual(reg.decisions[0].governs, ['RF-1.1']);
  });

  test('renderIndex — decisions without a date show a dash', () => {
    const reg = buildRegister([file('docs/decisions/ADR-0003-x.md', '---\nid: ADR-0003\ntitle: Senza data\nstatus: proposed\n---\n')], []);
    assert.ok(renderIndex(reg).includes('| [ADR-0003](ADR-0003-x.md) | Senza data | proposed | — | — | — | — |\n'));
  });

  test('renderIndex — one row per decision, generated header, escaped cells', () => {
    const reg = register([
      adr('ADR-0002', 'status: superseded\n'),
      file('docs/decisions/ADR-0014-x.md', '---\nid: ADR-0014\ntitle: Pipe | dentro\nstatus: accepted\ndate: 2026-09-17\nscope_change: true\nsupersedes: [ADR-0002]\n---\n'),
    ]);
    const index = renderIndex(reg);
    assert.ok(index.startsWith('<!-- generated by the Open Items Tracker extension'));
    assert.ok(index.includes('| [ADR-0014](ADR-0014-x.md) | Pipe \\| dentro | accepted · scope | 2026-09-17 | — | ADR-0002 | — |\n'));
    assert.ok(index.includes('| [ADR-0002](ADR-0002-slug.md) | Titolo ADR-0002 | superseded | 2026-09-17 | `docs/calls/c.md` | — | ADR-0014 |\n'));
    assert.ok(!index.includes('Items |'), 'the index no longer depends on the backlog');
  });
});
