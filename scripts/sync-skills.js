// ── Sync bundled skills ──────────────────────────────────────────────────────
// Regenerates skills/ from the author's source skills (the `fhub-*` originals):
// same content and version, generic names, MIT license (the extension's own).
//
// Usage: npm run sync-skills [-- <source skills folder>]
//   The source folder defaults to $SKILLS_SOURCE, then ~/.gemini/config/skills.

const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SRC = path.resolve(process.argv[2] || process.env.SKILLS_SOURCE || path.join(os.homedir(), '.gemini', 'config', 'skills'));
const DST = path.join(PROJECT_ROOT, 'skills');
const LICENSE = fs.readFileSync(path.join(PROJECT_ROOT, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n');

const SKILLS = {
  'open-items-tracker': {
    files: ['SKILL.md', 'CHANGELOG.md', 'references/backlog-format-v2.md', 'references/decision-register.md',
      'references/reconcile-playbook.md', 'scripts/check_open_items.py'],
    rewrite: {
      'SKILL.md': [
        ['(`docs/releases/open-items.md`) backed by', '(`docs/open-items.md`) backed by'],
        ['**Locate the backlog.** Look for `docs/releases/open-items.md`, then `docs/open-items.md`, then',
          '**Locate the backlog.** Look for `docs/open-items.md`, then `docs/releases/open-items.md`, then'],
      ],
    },
  },
  'call-analyzer': {
    files: ['SKILL.md', 'CHANGELOG.md'],
    rewrite: {
      'SKILL.md': [['# Call Analyzer (call-analyzer)', '# Call Analyzer']],
    },
  },
  'decision-diary': {
    files: ['SKILL.md', 'CHANGELOG.md'],
    // The source names Antigravity's write_to_file tool; the bundled one is agent-neutral.
    rewrite: {
      'SKILL.md': [
        ['The `write_to_file` tool creates all parent directories automatically, so there is no manual setup needed. On the first invocation the entire `docs/diary/` tree will be created from scratch.',
          'Create any missing parent directories: on the first invocation the whole `docs/diary/` tree is created from scratch.'],
        ['Write the diary entry directly using the `write_to_file` tool — do NOT show a preview or ask for confirmation first.',
          'Write the diary entry directly with your file-writing tool — do NOT show a preview or ask for confirmation first.'],
      ],
    },
  },
};

function fail(message) {
  console.error('❌ ' + message);
  process.exit(1);
}

/** fhub-<skill> → <skill> for the bundled skills; any other fhub reference is an error. */
function generic(text) {
  return Object.keys(SKILLS).reduce((t, name) => t.split('fhub-' + name).join(name), text);
}

function frontmatterField(skillMd, field) {
  const head = skillMd.match(/^---\n([\s\S]*?)\n---/);
  const m = head && head[1].match(new RegExp('^\\s*' + field + ':\\s*[\'"]?([^\'"\\n]+)', 'm'));
  return m ? m[1].trim() : undefined;
}

if (!fs.existsSync(SRC)) { fail('Source skills folder not found: ' + SRC); }

for (const [name, spec] of Object.entries(SKILLS)) {
  const srcDir = path.join(SRC, 'fhub-' + name);
  const dstDir = path.join(DST, name);
  if (!fs.existsSync(srcDir)) { fail('Missing source skill: ' + srcDir); }

  fs.rmSync(dstDir, { recursive: true, force: true });
  for (const rel of spec.files) {
    let text = fs.readFileSync(path.join(srcDir, rel), 'utf8').replace(/\r\n/g, '\n');
    text = generic(text);
    for (const [from, to] of (spec.rewrite[rel] || [])) {
      if (!text.includes(from)) { fail(`${name}/${rel}: rewrite target not found: ${from.slice(0, 60)}…`); }
      text = text.split(from).join(to);
    }
    if (rel === 'SKILL.md') {
      if (!/^license: Apache-2\.0$/m.test(text)) { fail(`${name}/SKILL.md: expected "license: Apache-2.0" in the source frontmatter`); }
      text = text.replace(/^license: Apache-2\.0$/m, 'license: MIT');
    }
    const leftover = text.match(/.{0,40}fhub.{0,40}/i);
    if (leftover) { fail(`${name}/${rel}: fhub reference left: ${leftover[0]}`); }
    const out = path.join(dstDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, text);
  }
  fs.writeFileSync(path.join(dstDir, 'LICENSE.txt'), LICENSE);

  const skillMd = fs.readFileSync(path.join(dstDir, 'SKILL.md'), 'utf8');
  const version = frontmatterField(skillMd, 'version');
  const author = frontmatterField(skillMd, 'author');
  const changelog = fs.readFileSync(path.join(dstDir, 'CHANGELOG.md'), 'utf8').match(/^## \[(\d+\.\d+\.\d+)\]/m);
  if (frontmatterField(skillMd, 'name') !== name) { fail(`${name}: frontmatter name is not "${name}"`); }
  if (!version || !author) { fail(`${name}: metadata.version and metadata.author are required`); }
  if (!changelog || changelog[1] !== version) {
    fail(`${name}: CHANGELOG starts at ${changelog ? changelog[1] : '(none)'} but SKILL.md says ${version}`);
  }
  console.log(`✓ ${name.padEnd(20)} ${version.padEnd(8)} ${author} · ${spec.files.length + 1} files`);
}
console.log('Skills synced from ' + SRC);
