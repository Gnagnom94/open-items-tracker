// ── Demo Recording Launcher ─────────────────────────────────────────────────
// Prepares a temporary workspace and launches Antigravity IDE with the
// extension loaded + demo test suite. Run via: npm run record-demos
//
// Prerequisites:
//   - Antigravity IDE installed
//   - ffmpeg installed and on PATH
//   - npm run compile-tests (run automatically via pretest)

const { runTests } = require('@vscode/test-electron');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

// ── Configuration ───────────────────────────────────────────────────────────

const ANTIGRAVITY_PATH = path.join(
  process.env.LOCALAPPDATA || '',
  'Programs', 'Antigravity IDE', 'Antigravity IDE.exe'
);

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DEMO_WORKSPACE_TEMPLATE = path.join(__dirname, 'demo-workspace');
const DEMO_WORKSPACE = path.join(PROJECT_ROOT, '.demo-workspace');
// Under the system temp folder, shown as ~\AppData\... by the installer.
const DEMO_SKILLS = path.join(require('os').tmpdir(), 'open-items-demo-skills');

// ── Workspace preparation ───────────────────────────────────────────────────

function prepareWorkspace() {
  console.log('📁 Preparing demo workspace...');

  for (const dir of [DEMO_WORKSPACE, DEMO_SKILLS]) {
    if (fs.existsSync(dir)) { fs.rmSync(dir, { recursive: true, force: true }); }
  }

  // Backlog (schema v2), decision register, call minutes and diary
  fs.cpSync(DEMO_WORKSPACE_TEMPLATE, DEMO_WORKSPACE, { recursive: true });

  // The skills demo installs into a throwaway folder, never into the real one.
  // A prefixed variant shows how an existing skill "covers" a bundled one.
  const variant = path.join(DEMO_SKILLS, 'team-decision-diary');
  fs.mkdirSync(variant, { recursive: true });
  fs.writeFileSync(path.join(variant, 'SKILL.md'), ['---', 'name: team-decision-diary', '---', ''].join('\n'));
  const settingsPath = path.join(DEMO_WORKSPACE, '.vscode', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings['openItemsTracker.skillPathClaudeCode'] = DEMO_SKILLS;
  settings['openItemsTracker.skillPathAntigravity'] = DEMO_SKILLS;
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

  // Initialize git repo (needed for git diff demos, and to reset between scenarios)
  execSync('git init', { cwd: DEMO_WORKSPACE, stdio: 'ignore' });
  execSync('git config core.autocrlf false', { cwd: DEMO_WORKSPACE, stdio: 'ignore' });
  execSync('git add -A', { cwd: DEMO_WORKSPACE, stdio: 'ignore' });
  execSync('git -c user.name="Demo" -c user.email="demo@test.com" commit -m "initial"', {
    cwd: DEMO_WORKSPACE,
    stdio: 'ignore',
  });

  console.log('  ✓ Workspace ready at', DEMO_WORKSPACE);
}

// ── Output directory ────────────────────────────────────────────────────────

function ensureOutputDir() {
  const outputDir = path.join(PROJECT_ROOT, 'media', 'demos');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  return outputDir;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  // Verify Antigravity IDE exists
  if (!fs.existsSync(ANTIGRAVITY_PATH)) {
    console.error('❌ Antigravity IDE not found at:', ANTIGRAVITY_PATH);
    console.error('   Please install it or update the ANTIGRAVITY_PATH in this script.');
    process.exit(1);
  }

  // Verify ffmpeg
  try {
    execSync('ffmpeg -version', { stdio: 'ignore' });
  } catch {
    console.error('❌ ffmpeg not found on PATH. Please install it.');
    process.exit(1);
  }

  prepareWorkspace();
  const outputDir = ensureOutputDir();

  // Parse scenario filter from CLI args (everything after the script name)
  // Usage: npm run record-demos -- sort-filter inline-edit
  const scenarioArgs = process.argv.slice(2).filter(a => !a.startsWith('-'));
  const scenarioFilter = scenarioArgs.length > 0 ? scenarioArgs.join(',') : '';

  console.log('');
  console.log('🎬 Launching Antigravity IDE for demo recording...');
  console.log('   Output: ' + outputDir);
  if (scenarioFilter) {
    console.log('   Scenarios: ' + scenarioArgs.join(', '));
  } else {
    console.log('   Scenarios: all');
  }
  console.log('');

  try {
    await runTests({
      vscodeExecutablePath: ANTIGRAVITY_PATH,
      extensionDevelopmentPath: PROJECT_ROOT,
      extensionTestsPath: path.join(PROJECT_ROOT, 'out', 'test', 'demo', 'index.js'),
      launchArgs: [
        DEMO_WORKSPACE,
        '--new-window',
        '--disable-extensions',       // disable other extensions for clean UI
        '--disable-gpu',              // force software rendering (gdigrab can't capture GPU-rendered content)
        '--disable-gpu-compositing',  // ensure window content goes through GDI
        '--skip-welcome',
        '--skip-release-notes',
      ],
      extensionTestsEnv: {
        DEMO_OUTPUT_DIR: outputDir,
        DEMO_WORKSPACE_PATH: DEMO_WORKSPACE,
        DEMO_SKILLS_PATH: DEMO_SKILLS,
        DEMO_SCENARIOS: scenarioFilter,
      },
    });

    console.log('');
    console.log('✅ All demo GIFs generated successfully!');
    console.log('   Output: ' + outputDir);

    // List generated GIFs
    const gifs = fs.readdirSync(outputDir).filter(f => f.endsWith('.gif'));
    for (const gif of gifs) {
      const stats = fs.statSync(path.join(outputDir, gif));
      console.log(`   📸 ${gif} — ${(stats.size / 1024).toFixed(0)} KB`);
    }

  } catch (err) {
    console.error('❌ Demo recording failed:', err);
    process.exit(1);
  } finally {
    // Cleanup workspace (retry briefly on Windows while Antigravity IDE releases file locks)
    for (const dir of [DEMO_WORKSPACE, DEMO_SKILLS]) {
      try {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        }
      } catch (cleanupErr) {
        console.warn(`⚠️  Could not remove temp dir ${dir}: ${cleanupErr.message}`);
      }
    }
  }
}

main();
