import * as assert from 'assert';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  promptSkillInstall, showSkillStatus, BUNDLED_SKILLS, resolveSkillsRoot, collectRelativeFiles,
  compareSkill, findCoveringSkill, skillStates, pendingSkills, installSkills, displayPath,
  readSkillVersion, skillDescription,
} from '../skillInstaller';

function mockContext(ext: vscode.Extension<unknown>): vscode.ExtensionContext {
  const globalState = new Map<string, unknown>();
  return {
    extensionUri: ext.extensionUri,
    globalState: {
      get: <T>(key: string, defaultValue?: T): T => (globalState.get(key) ?? defaultValue) as T,
      update: async (key: string, value: unknown) => { globalState.set(key, value); },
    },
  } as unknown as vscode.ExtensionContext;
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

suite('skillInstaller Test Suite', () => {

  let ext: vscode.Extension<unknown>;
  let tmp: string;
  let source: string;
  let target: string;

  suiteSetup(async () => {
    ext = vscode.extensions.getExtension('Gnagnom94.open-items-tracker')!;
    await ext.activate();
  });

  setup(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oit-skills-'));
    source = path.join(tmp, 'bundled');
    target = path.join(tmp, 'agent-skills');
    for (const s of BUNDLED_SKILLS) {
      write(path.join(source, s.name, 'SKILL.md'), `---\nname: ${s.name}\n---\n`);
    }
    write(path.join(source, 'open-items-tracker', 'scripts', 'check.py'), 'print(1)');
  });

  teardown(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  });

  // ── Bundle ─────────────────────────────────────────────────────────────────

  test('the extension bundles every skill it installs, as generic variants', () => {
    assert.deepStrictEqual(BUNDLED_SKILLS.map(s => s.name), ['open-items-tracker', 'call-analyzer', 'decision-diary']);
    for (const s of BUNDLED_SKILLS) {
      const dir = path.join(ext.extensionUri.fsPath, 'skills', s.name);
      assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')), `${s.name}/SKILL.md is bundled`);
      const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
      assert.ok(text.includes(`name: ${s.name}`), `${s.name} declares its own name`);
      for (const rel of collectRelativeFiles(dir)) {
        assert.ok(!/fhub/i.test(fs.readFileSync(path.join(dir, rel), 'utf8')), `${s.name}/${rel} carries no fhub reference`);
      }
    }
  });

  test('every bundled skill declares author, version and the MIT license, with changelog and license text', () => {
    for (const s of BUNDLED_SKILLS) {
      const dir = path.join(ext.extensionUri.fsPath, 'skills', s.name);
      const head = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/)![1];
      assert.match(head, /^license: MIT$/m, `${s.name}: license`);
      assert.match(head, /^\s+author: Matteo Atzeni$/m, `${s.name}: author`);
      const version = readSkillVersion(dir);
      assert.match(version ?? '', /^\d+\.\d+\.\d+$/, `${s.name}: semver version`);

      const changelog = fs.readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8').match(/^## \[(\d+\.\d+\.\d+)\]/m);
      assert.strictEqual(changelog?.[1], version, `${s.name}: CHANGELOG starts at the SKILL.md version`);
      assert.ok(fs.readFileSync(path.join(dir, 'LICENSE.txt'), 'utf8').startsWith('MIT License'), `${s.name}: LICENSE.txt`);
    }
  });

  // ── Paths ──────────────────────────────────────────────────────────────────

  test('resolveSkillsRoot — per-agent defaults; an override is the root or the skill folder', () => {
    const home = path.join(tmp, 'home');
    assert.strictEqual(resolveSkillsRoot(false, '', home), path.join(home, '.claude', 'skills'));
    assert.strictEqual(resolveSkillsRoot(true, '  ', home), path.join(home, '.gemini', 'config', 'skills'));
    assert.strictEqual(resolveSkillsRoot(false, path.join(tmp, 'custom'), home), path.join(tmp, 'custom'));
    assert.strictEqual(resolveSkillsRoot(true, path.join(tmp, 'custom', 'open-items-tracker'), home), path.join(tmp, 'custom'));
    assert.ok(resolveSkillsRoot(false, '').endsWith(path.join('.claude', 'skills')));
  });

  test('displayPath — the home folder is shown as ~, other paths unchanged', () => {
    const home = path.join(tmp, 'home');
    assert.strictEqual(displayPath(path.join(home, '.claude', 'skills'), home), path.join('~', '.claude', 'skills'));
    assert.strictEqual(displayPath(home, home), '~');
    assert.strictEqual(displayPath(home + '-other', home), home + '-other', 'a sibling that shares the prefix is not home');
    assert.strictEqual(displayPath(path.join(tmp, 'elsewhere'), home), path.join(tmp, 'elsewhere'));
    const cased = process.platform === 'win32' ? path.join(home.toUpperCase(), 'x') : path.join(home, 'x');
    assert.strictEqual(displayPath(cased, home), path.join('~', 'x'));
    assert.ok(displayPath(path.join(os.homedir(), 'a')).startsWith('~'));
  });

  // ── State ──────────────────────────────────────────────────────────────────

  test('compareSkill — missing, current, outdated by content and by file list', () => {
    const src = path.join(source, 'open-items-tracker');
    const dst = path.join(target, 'open-items-tracker');
    assert.deepStrictEqual(collectRelativeFiles(src), ['SKILL.md', path.join('scripts', 'check.py')]);
    assert.strictEqual(compareSkill(src, dst), 'missing');
    fs.cpSync(src, dst, { recursive: true });
    assert.strictEqual(compareSkill(src, dst), 'current');
    write(path.join(dst, 'SKILL.md'), 'edited');
    assert.strictEqual(compareSkill(src, dst), 'outdated');
    fs.cpSync(src, dst, { recursive: true, force: true });
    write(path.join(dst, 'extra.md'), 'x');
    assert.strictEqual(compareSkill(src, dst), 'outdated');
  });

  test('findCoveringSkill — a prefixed variant with a SKILL.md covers the bundled skill', () => {
    assert.strictEqual(findCoveringSkill(path.join(tmp, 'nowhere'), 'call-analyzer'), undefined);
    write(path.join(target, 'fhub-call-analyzer', 'SKILL.md'), '---\nname: fhub-call-analyzer\n---\n');
    fs.mkdirSync(path.join(target, 'x-decision-diary'), { recursive: true });   // no SKILL.md: not a skill
    write(path.join(target, 'notes-call-analyzer'), 'a file, not a folder');
    assert.strictEqual(findCoveringSkill(target, 'call-analyzer'), 'fhub-call-analyzer');
    assert.strictEqual(findCoveringSkill(target, 'decision-diary'), undefined);
  });

  test('skillStates / pendingSkills / installSkills — install only what is missing or outdated', () => {
    write(path.join(target, 'fhub-decision-diary', 'SKILL.md'), '---\nname: fhub-decision-diary\n---\n');
    let states = skillStates(source, target);
    assert.deepStrictEqual(states.map(s => [s.name, s.state, s.coveredBy]), [
      ['open-items-tracker', 'missing', undefined],
      ['call-analyzer', 'missing', undefined],
      ['decision-diary', 'covered', 'fhub-decision-diary'],
    ]);
    const pending = pendingSkills(states);
    assert.deepStrictEqual(pending.map(s => s.name), ['open-items-tracker', 'call-analyzer']);

    assert.deepStrictEqual(installSkills(pending), ['open-items-tracker', 'call-analyzer']);
    assert.ok(fs.existsSync(path.join(target, 'open-items-tracker', 'scripts', 'check.py')));
    assert.ok(!fs.existsSync(path.join(target, 'decision-diary')), 'a covered skill is not duplicated');

    write(path.join(source, 'call-analyzer', 'SKILL.md'), '---\nname: call-analyzer\n---\nnew version\n');
    states = skillStates(source, target);
    assert.deepStrictEqual(states.map(s => s.state), ['current', 'outdated', 'covered']);
    assert.deepStrictEqual(pendingSkills(states).map(s => s.name), ['call-analyzer']);

    // Installed explicitly next to its variant: from then on it is tracked as installed.
    installSkills([states[2]]);
    assert.strictEqual(skillStates(source, target)[2].state, 'current');
  });

  test('readSkillVersion — metadata.version from the frontmatter, quoted or not, any line ending', () => {
    const dir = path.join(tmp, 'v');
    assert.strictEqual(readSkillVersion(dir), undefined, 'no SKILL.md');
    write(path.join(dir, 'SKILL.md'), '# no frontmatter\n');
    assert.strictEqual(readSkillVersion(dir), undefined);
    write(path.join(dir, 'SKILL.md'), '---\nname: v\n---\nversion: 9.9.9 in the body does not count\n');
    assert.strictEqual(readSkillVersion(dir), undefined);
    write(path.join(dir, 'SKILL.md'), '---\r\nname: v\r\nmetadata:\r\n  author: A\r\n  version: 1.2.3\r\n---\r\n');
    assert.strictEqual(readSkillVersion(dir), '1.2.3');
    write(path.join(dir, 'SKILL.md'), "---\nname: v\nmetadata:\n  version: '2.0.0'\n---\n");
    assert.strictEqual(readSkillVersion(dir), '2.0.0');
  });

  test('skillStates carries bundled and installed versions; skillDescription shows the update', () => {
    const versioned = (v: string) => `---\nname: call-analyzer\nmetadata:\n  version: ${v}\n---\n`;
    write(path.join(source, 'call-analyzer', 'SKILL.md'), versioned('1.2.0'));
    write(path.join(target, 'call-analyzer', 'SKILL.md'), versioned('1.1.0'));
    const s = skillStates(source, target)[1];
    assert.deepStrictEqual([s.state, s.version, s.installedVersion], ['outdated', '1.2.0', '1.1.0']);
    assert.strictEqual(skillDescription(s), 'update available: 1.1.0 → 1.2.0');

    assert.strictEqual(skillDescription({ ...s, installedVersion: undefined }), 'update available');
    assert.strictEqual(skillDescription({ ...s, installedVersion: '1.2.0' }), 'update available', 'same version, different files');
    assert.strictEqual(skillDescription({ ...s, state: 'current' }), 'up to date');
    assert.strictEqual(skillDescription({ ...s, state: 'missing' }), 'not installed');
    assert.strictEqual(skillDescription({ ...s, state: 'covered', coveredBy: 'team-call-analyzer' }),
      'covered by team-call-analyzer — select to install anyway');
  });

  // ── UI entry points ────────────────────────────────────────────────────────

  test('promptSkillInstall — returns without prompting after "Don\'t Ask Again"', async () => {
    const context = mockContext(ext);
    await context.globalState.update('openItemsTracker.skillDontAsk', true);
    await promptSkillInstall(context);
  });

  test('showSkillStatus — opens the status list without throwing', async () => {
    const promise = showSkillStatus(mockContext(ext));
    setTimeout(() => vscode.commands.executeCommand('workbench.action.closeQuickOpen'), 100);
    await promise;
  });
});
