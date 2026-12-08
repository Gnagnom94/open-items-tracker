// ── AI skill installer ───────────────────────────────────────────────────────
// The extension bundles the skills that produce what it reads:
//   open-items-tracker — the backlog and the decision register
//   call-analyzer      — call minutes (Key Decisions, Action Items → Inbox)
//   decision-diary     — diary entries (Decisions, Open Items → Inbox)
// They are installed side by side in the agent's skills folder. A skill already
// present under a prefixed name (e.g. `fhub-call-analyzer`) counts as covering
// the bundled one: installing both would give the agent two skills with the
// same triggers.

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const DONT_ASK_KEY = 'openItemsTracker.skillDontAsk';

export interface BundledSkill {
    name: string;
    summary: string;
}

export const BUNDLED_SKILLS: readonly BundledSkill[] = [
    { name: 'open-items-tracker', summary: 'backlog, decision register, reconciliation' },
    { name: 'call-analyzer', summary: 'call minutes: decisions and action items' },
    { name: 'decision-diary', summary: 'session diary: decisions and open items' },
];

export type SkillStateKind = 'current' | 'outdated' | 'missing' | 'covered';

export interface SkillState extends BundledSkill {
    sourceDir: string;
    targetDir: string;
    state: SkillStateKind;
    /** `metadata.version` of the bundled copy, and of the installed one when present. */
    version?: string;
    installedVersion?: string;
    /** Folder of the installed variant that covers this skill (state `covered`). */
    coveredBy?: string;
}

type IDEKind = 'antigravity' | 'cursor' | 'windsurf' | 'vscode';

function detectIDE(): IDEKind {
    const name = vscode.env.appName.toLowerCase();
    /* c8 ignore next 3 -- branches depend on host IDE at runtime */
    if (name.includes('antigravity')) { return 'antigravity'; }
    if (name.includes('cursor'))      { return 'cursor'; }
    if (name.includes('windsurf'))    { return 'windsurf'; }
    return 'vscode';
}

function getIDEName(ide: IDEKind): string {
    /* c8 ignore next 6 -- branches depend on host IDE at runtime */
    switch (ide) {
        case 'antigravity': return 'Antigravity IDE';
        case 'cursor':      return 'Cursor';
        case 'windsurf':    return 'Windsurf';
        default:            return 'VS Code';
    }
}

// ── Paths ────────────────────────────────────────────────────────────────────

/**
 * Folder the skills are installed into. An override may name the skills folder
 * itself, or — as in earlier versions — the `open-items-tracker` folder inside it.
 */
export function resolveSkillsRoot(antigravity: boolean, override: string, home: string = os.homedir()): string {
    const trimmed = override.trim();
    if (trimmed) {
        return path.basename(trimmed) === 'open-items-tracker' ? path.dirname(trimmed) : trimmed;
    }
    return antigravity
        ? path.join(home, '.gemini', 'config', 'skills')
        : path.join(home, '.claude', 'skills');
}

/** A path as shown to the user: the home folder abbreviated to `~`. */
export function displayPath(p: string, home: string = os.homedir()): string {
    /* c8 ignore next 3 -- branch depends on the host OS */
    const sameCase = process.platform === 'win32'
        ? p.toLowerCase().startsWith(home.toLowerCase())
        : p.startsWith(home);
    const rest = p.slice(home.length);
    return sameCase && (rest === '' || rest.startsWith(path.sep)) ? '~' + rest : p;
}

function skillsRootFor(ide: IDEKind): string {
    const cfg = vscode.workspace.getConfiguration('openItemsTracker');
    /* c8 ignore next 3 -- branch depends on host IDE at runtime */
    const override = ide === 'antigravity'
        ? cfg.get<string>('skillPathAntigravity', '')
        : cfg.get<string>('skillPathClaudeCode', '');
    return resolveSkillsRoot(ide === 'antigravity', override);
}

function isDefaultAntigravityPathUnverified(ide: IDEKind): boolean {
    if (ide !== 'antigravity') { return false; }
    /* c8 ignore start -- Antigravity host only */
    const override = vscode.workspace.getConfiguration('openItemsTracker').get<string>('skillPathAntigravity', '').trim();
    return !override && process.platform !== 'win32';
    /* c8 ignore stop */
}

// ── State ────────────────────────────────────────────────────────────────────

export function collectRelativeFiles(dir: string, base?: string): string[] {
    const root = base ?? dir;
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { files.push(...collectRelativeFiles(full, root)); }
        else { files.push(path.relative(root, full)); }
    }
    return files.sort();
}

/** Installed copy vs bundled copy: same files with the same content, or not. */
export function compareSkill(sourceDir: string, targetDir: string): 'current' | 'outdated' | 'missing' {
    if (!fs.existsSync(path.join(targetDir, 'SKILL.md'))) { return 'missing'; }
    const bundled = collectRelativeFiles(sourceDir);
    const installed = collectRelativeFiles(targetDir);
    if (bundled.join('\n') !== installed.join('\n')) { return 'outdated'; }
    const same = bundled.every(rel =>
        fs.readFileSync(path.join(sourceDir, rel), 'utf8') === fs.readFileSync(path.join(targetDir, rel), 'utf8'));
    return same ? 'current' : 'outdated';
}

/** A differently-named installed skill that provides the same one, e.g. `fhub-call-analyzer`. */
export function findCoveringSkill(skillsRoot: string, name: string): string | undefined {
    if (!fs.existsSync(skillsRoot)) { return undefined; }
    return fs.readdirSync(skillsRoot, { withFileTypes: true })
        .filter(e => e.isDirectory() && e.name !== name && e.name.endsWith(`-${name}`))
        .map(e => e.name)
        .find(dir => fs.existsSync(path.join(skillsRoot, dir, 'SKILL.md')));
}

/** `metadata.version` from a skill's SKILL.md frontmatter, if any. */
export function readSkillVersion(skillDir: string): string | undefined {
    const file = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(file)) { return undefined; }
    const head = fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const version = head ? head[1].match(/^\s+version:\s*['"]?([^'"\r\n]+)/m) : null;
    return version ? version[1].trim() : undefined;
}

export function skillStates(sourceRoot: string, skillsRoot: string): SkillState[] {
    return BUNDLED_SKILLS.map(skill => {
        const sourceDir = path.join(sourceRoot, skill.name);
        const targetDir = path.join(skillsRoot, skill.name);
        const compared = compareSkill(sourceDir, targetDir);
        const versions = { version: readSkillVersion(sourceDir), installedVersion: readSkillVersion(targetDir) };
        if (compared === 'missing') {
            const coveredBy = findCoveringSkill(skillsRoot, skill.name);
            if (coveredBy) { return { ...skill, ...versions, sourceDir, targetDir, state: 'covered' as const, coveredBy }; }
        }
        return { ...skill, ...versions, sourceDir, targetDir, state: compared };
    });
}

/** Skills that should be offered: not installed (and not covered by a variant), or out of date. */
export function pendingSkills(states: SkillState[]): SkillState[] {
    return states.filter(s => s.state === 'missing' || s.state === 'outdated');
}

/** Copy the bundled skills over their targets. Returns the names installed. */
export function installSkills(states: SkillState[]): string[] {
    const installed: string[] = [];
    for (const s of states) {
        fs.mkdirSync(s.targetDir, { recursive: true });
        fs.cpSync(s.sourceDir, s.targetDir, { recursive: true, force: true });
        installed.push(s.name);
    }
    return installed;
}

function sourceRoot(context: vscode.ExtensionContext): string {
    return path.join(context.extensionUri.fsPath, 'skills');
}

/* c8 ignore start -- user-facing install: dialogs and notifications */
function installWithFeedback(states: SkillState[], verb: string): void {
    if (states.length === 0) { return; }
    try {
        const names = installSkills(states);
        vscode.window.showInformationMessage(`Open Items Tracker: ${verb} ${names.join(', ')} in ${displayPath(path.dirname(states[0].targetDir))}`);
    } catch (err) {
        vscode.window.showErrorMessage(`Open Items Tracker: Failed to install skills — ${err}`);
    }
}
/* c8 ignore stop */

// ── Activation prompt ────────────────────────────────────────────────────────

export async function promptSkillInstall(context: vscode.ExtensionContext): Promise<void> {
    const enabled = vscode.workspace.getConfiguration('openItemsTracker').get<boolean>('promptSkillInstall', true);
    /* c8 ignore next -- config toggle tested via showSkillStatus path */
    if (!enabled) { return; }
    if (context.globalState.get<boolean>(DONT_ASK_KEY, false)) { return; }

    /* c8 ignore start -- runs from bundled dist/ code during activation */
    const ide = detectIDE();
    const root = skillsRootFor(ide);
    const pending = pendingSkills(skillStates(sourceRoot(context), root));
    if (pending.length === 0) { return; }

    // delay so the prompt doesn't collide with other activation-time UI
    await new Promise(resolve => setTimeout(resolve, 2000));

    const warning = isDefaultAntigravityPathUnverified(ide)
        ? ' ⚠ Path unverified on this OS — set Settings › skillPathAntigravity if wrong.'
        : '';
    const updating = pending.every(s => s.state === 'outdated');
    const list = pending.map(s => `${s.name}${s.state === 'outdated' ? ' (update)' : ''}`).join(', ');
    const action = await vscode.window.showInformationMessage(
        `Open Items Tracker: ${updating ? 'update' : 'install'} AI skills for ${getIDEName(ide)} — ${list} → ${displayPath(root)}${warning}`,
        updating ? 'Update' : 'Install',
        'Not Now',
        "Don't Ask Again"
    );
    if (action === 'Install' || action === 'Update') {
        installWithFeedback(pending, updating ? 'Updated' : 'Installed');
    } else if (action === "Don't Ask Again") {
        await context.globalState.update(DONT_ASK_KEY, true);
    }
    /* c8 ignore stop */
}

// ── Status & install command ─────────────────────────────────────────────────

const STATE_LABEL: Record<SkillStateKind, { icon: string; text: string }> = {
    current: { icon: '$(check)', text: 'up to date' },
    outdated: { icon: '$(cloud-download)', text: 'update available' },
    missing: { icon: '$(circle-slash)', text: 'not installed' },
    covered: { icon: '$(link)', text: 'covered by' },
};

/** Status-list description of a skill: its state, with versions when they differ. */
export function skillDescription(s: SkillState): string {
    const text = STATE_LABEL[s.state].text;
    if (s.state === 'covered') { return `${text} ${s.coveredBy} — select to install anyway`; }
    if (s.state === 'outdated' && s.installedVersion && s.installedVersion !== s.version) {
        return `${text}: ${s.installedVersion} → ${s.version}`;
    }
    return text;
}

export async function showSkillStatus(context: vscode.ExtensionContext): Promise<void> {
    const ide = detectIDE();
    const root = skillsRootFor(ide);
    const states = skillStates(sourceRoot(context), root);
    const pending = pendingSkills(states);
    const pathUnverified = isDefaultAntigravityPathUnverified(ide);

    type Action = 'skill' | 'all' | 'reinstallAll' | 'openFolder' | 'settings' | 'resetPrompt';
    type Item = vscode.QuickPickItem & { action: Action; skill?: SkillState };
    const items: Item[] = [];

    /* c8 ignore next 3 -- QuickPick item: requires unverified path on target OS */
    if (pathUnverified) {
        items.push({ label: '$(warning) Path unverified on this OS', description: 'Set "skillPathAntigravity" in Settings', action: 'settings' });
    }

    for (const s of states) {
        const label = STATE_LABEL[s.state];
        items.push({
            label: `${label.icon} ${[s.name, s.version].filter(Boolean).join(' ')}`,
            description: skillDescription(s),
            detail: s.summary,
            action: 'skill',
            skill: s,
        });
    }

    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator, action: 'all' });
    if (pending.length) {
        items.push({ label: '$(cloud-download) Install / update all', description: pending.map(s => s.name).join(', '), action: 'all' });
    }
    items.push({ label: '$(sync) Reinstall all', description: 'Overwrite every installed bundled skill', action: 'reinstallAll' });
    items.push({ label: '$(folder-opened) Open skills folder', description: displayPath(root), action: 'openFolder' });
    items.push({ label: '$(bell) Re-enable install prompt', description: 'Reset "Don\'t Ask Again" — prompt reappears on next startup', action: 'resetPrompt' });

    const qp = vscode.window.createQuickPick<Item>();
    qp.title = `AI skills — ${getIDEName(ide)}`;
    /* c8 ignore next 3 -- depends on what is installed in the user's skills folder */
    qp.placeholder = pending.length
        ? `${pending.length} skill(s) to install or update — ${displayPath(root)}`
        : `All bundled skills installed or covered — ${displayPath(root)}`;
    qp.items = items;

    /* c8 ignore start -- QuickPick accept handler: requires user interaction */
    qp.onDidAccept(async () => {
        const selected = qp.selectedItems[0];
        qp.hide();
        if (!selected) { return; }
        switch (selected.action) {
            case 'skill':
                await context.globalState.update(DONT_ASK_KEY, false);
                installWithFeedback([selected.skill!], selected.skill!.state === 'current' ? 'Reinstalled' : 'Installed');
                break;
            case 'all':
                await context.globalState.update(DONT_ASK_KEY, false);
                installWithFeedback(pending, 'Installed');
                break;
            case 'reinstallAll':
                installWithFeedback(states.filter(s => s.state !== 'covered'), 'Reinstalled');
                break;
            case 'openFolder':
                fs.mkdirSync(root, { recursive: true });
                vscode.env.openExternal(vscode.Uri.file(root));
                break;
            case 'settings':
                vscode.commands.executeCommand('workbench.action.openSettings', 'openItemsTracker.skillPathAntigravity');
                break;
            case 'resetPrompt':
                await context.globalState.update(DONT_ASK_KEY, false);
                vscode.window.showInformationMessage('Open Items Tracker: Skill install prompt re-enabled.');
                break;
        }
    });
    /* c8 ignore stop */

    qp.onDidHide(() => qp.dispose());
    qp.show();
}
