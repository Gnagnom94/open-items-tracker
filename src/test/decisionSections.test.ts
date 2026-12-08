import * as assert from 'assert';
import {
  parseSections, withDecisionSection, withDecisionFields, formatDecisionFile, parseDecision,
} from '../decisions';

const ADR = formatDecisionFile({
  id: 'ADR-0014', title: 'Stato risorsa calcolato', date: '2026-09-17',
  source: 'docs/calls/c.md', context: 'Stato impostato a mano', decision: 'Calcolato dalle matricole',
});

suite('Decision sections and fields', () => {

  // ── parseSections ──────────────────────────────────────────────────────────

  test('parseSections — canonical keys in Italian and English, unknown sections kept', () => {
    const sections = parseSections([
      '# ADR-0001 — Titolo',
      'testo fuori sezione ignorato',
      '## Contesto',
      'riga 1',
      '',
      'riga 2',
      '## Decision',
      'fatto',
      '## Alternative scartate',
      'opzione B',
      '## Notes',
    ].join('\n'));
    assert.deepStrictEqual(sections, [
      { heading: 'Contesto', key: 'context', text: 'riga 1\n\nriga 2' },
      { heading: 'Decision', key: 'decision', text: 'fatto' },
      { heading: 'Alternative scartate', key: undefined, text: 'opzione B' },
      { heading: 'Notes', key: 'notes', text: '' },
    ]);
  });

  test('parseDecision — exposes the sections of the body', () => {
    const d = parseDecision({ path: 'docs/decisions/ADR-0014-x.md', content: ADR });
    assert.deepStrictEqual(d.sections.map(s => [s.key, s.text]), [
      ['context', 'Stato impostato a mano'],
      ['decision', 'Calcolato dalle matricole'],
      ['consequences', ''],
    ]);
  });

  // ── withDecisionSection ────────────────────────────────────────────────────

  test('withDecisionSection — replaces an existing section by key, leaving the rest untouched', () => {
    const updated = withDecisionSection(ADR, 'decision', 'Stato calcolato\n\ndalle matricole attive');
    const sections = parseSections(parseDecision({ path: 'ADR-0014.md', content: updated }).body);
    assert.strictEqual(sections.find(s => s.key === 'decision')!.text, 'Stato calcolato\n\ndalle matricole attive');
    assert.strictEqual(sections.find(s => s.key === 'context')!.text, 'Stato impostato a mano');
    assert.ok(updated.startsWith('---\nid: ADR-0014'), 'frontmatter untouched');
    assert.ok(updated.endsWith('\n') && !updated.endsWith('\n\n\n'));
  });

  test('withDecisionSection — clearing a section keeps its heading', () => {
    const updated = withDecisionSection(ADR, 'context', '   ');
    assert.ok(updated.includes('## Contesto\n\n## Decisione'));
  });

  test('withDecisionSection — a missing canonical section is inserted in canonical order', () => {
    const noContext = [
      '---', 'id: ADR-0001', '---', '# ADR-0001 — T', '', '## Decisione', 'd', '', '## Note', 'n', '',
    ].join('\n');
    const withContext = withDecisionSection(noContext, 'context', 'c');
    assert.deepStrictEqual(parseSections(withContext.split('---\n')[2]).map(s => s.heading), ['Contesto', 'Decisione', 'Note']);

    const withConsequences = withDecisionSection(noContext, 'consequences', 'x');
    assert.deepStrictEqual(parseSections(withConsequences.split('---\n')[2]).map(s => s.heading), ['Decisione', 'Conseguenze', 'Note']);

    const withNotes = withDecisionSection(ADR, 'notes', 'coexists con ADR-0002');
    assert.deepStrictEqual(parseSections(withNotes.split('---\n')[2]).map(s => s.heading), ['Contesto', 'Decisione', 'Conseguenze', 'Note']);
    assert.ok(!withNotes.includes('\n\n\n'));
  });

  test('withDecisionSection — sections addressed by exact heading, custom ones appended', () => {
    const custom = withDecisionSection(ADR, 'Alternative scartate', 'opzione B');
    assert.ok(custom.trimEnd().endsWith('## Alternative scartate\nopzione B'));
    const edited = withDecisionSection(custom, 'Alternative scartate', 'opzione C');
    assert.ok(edited.includes('## Alternative scartate\nopzione C'));
    assert.ok(!edited.includes('opzione B'));
  });

  test('withDecisionSection — English headings are matched by key', () => {
    const english = '---\nid: ADR-0002\n---\n# ADR-0002 — T\n\n## Context\nold\n';
    assert.ok(withDecisionSection(english, 'context', 'new').includes('## Context\nnew'));
  });

  test('withDecisionSection — files without frontmatter', () => {
    assert.strictEqual(withDecisionSection('## Decisione\nold', 'decision', 'new'), '## Decisione\nnew\n');
  });

  // ── withDecisionFields ─────────────────────────────────────────────────────

  test('withDecisionFields — title also rewrites the heading', () => {
    const updated = withDecisionFields(ADR, { title: '  Stato risorsa algoritmico ' });
    assert.ok(updated.includes('title: Stato risorsa algoritmico\n'));
    assert.ok(updated.includes('# ADR-0014 — Stato risorsa algoritmico\n'));
  });

  test('withDecisionFields — title without id, or without a heading', () => {
    const noId = withDecisionFields('---\ntitle: a\n---\n# a\n', { title: 'b' });
    assert.ok(noId.endsWith('# b\n'));
    const noHeading = withDecisionFields('---\nid: ADR-0001\ntitle: a\n---\ntesto\n', { title: 'b' });
    assert.strictEqual(noHeading, '---\nid: ADR-0001\ntitle: b\n---\ntesto\n');
  });

  test('withDecisionFields — date, source, scope change on and off', () => {
    let updated = withDecisionFields(ADR, { date: '2026-09-18', source: ' docs/calls/d.md ', scopeChange: true });
    assert.ok(updated.includes('date: 2026-09-18'));
    assert.ok(updated.includes('source: docs/calls/d.md\n'));
    assert.ok(updated.includes('scope_change: true'));
    updated = withDecisionFields(updated, { scopeChange: false });
    assert.ok(!updated.includes('scope_change'));
    assert.strictEqual(withDecisionFields(updated, { scopeChange: false }), updated, 'removing a missing field is a no-op');
  });

  test('withDecisionFields — supersedes replaced as a whole, deduplicated, blanks dropped', () => {
    const updated = withDecisionFields(ADR, { supersedes: ['ADR-0002', ' ADR-0003', 'ADR-0002', ''] });
    assert.ok(updated.includes('supersedes: [ADR-0002, ADR-0003]'));
    assert.ok(withDecisionFields(updated, { supersedes: [] }).includes('supersedes: []'));
    const combined = withDecisionFields(updated, { supersedes: ['ADR-0005'], addSupersedes: 'ADR-0006' });
    assert.ok(combined.includes('supersedes: [ADR-0005, ADR-0006]'));
  });

  test('CRLF ADR files parse sections and preserve line endings on field/section updates', () => {
    const crlfAdr = [
      '---',
      'id: ADR-0006',
      'title: Sign-in with Google and Apple',
      'status: proposed',
      'date: 2025-12-10',
      'supersedes: []',
      '---',
      '# ADR-0006 — Sign-in with Google and Apple',
      '',
      '## Context',
      'App Store rules require Sign in with Apple.',
      '',
      '## Consequences',
      'GitHub users must link another login.',
      '',
    ].join('\r\n');

    const parsed = parseDecision({ path: 'docs/decisions/ADR-0006.md', content: crlfAdr });
    assert.strictEqual(parsed.status, 'proposed');
    assert.deepStrictEqual(parsed.sections.map(s => [s.key, s.text]), [
      ['context', 'App Store rules require Sign in with Apple.'],
      ['consequences', 'GitHub users must link another login.'],
    ]);

    const statusUpdated = withDecisionFields(crlfAdr, { status: 'accepted' });
    assert.ok(statusUpdated.includes('status: accepted\r\n'));
    assert.strictEqual(parseDecision({ path: 'ADR-0006.md', content: statusUpdated }).status, 'accepted');

    const sectionUpdated = withDecisionSection(statusUpdated, 'consequences', 'Updated consequence.');
    assert.ok(sectionUpdated.includes('## Consequences\r\nUpdated consequence.\r\n'));
    assert.strictEqual(
      parseDecision({ path: 'ADR-0006.md', content: sectionUpdated }).sections.find(s => s.key === 'consequences')!.text,
      'Updated consequence.'
    );
  });
});
