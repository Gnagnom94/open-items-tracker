// Antigravity SessionStart & PreInvocation lifecycle hook for Open Items Tracker.
// 1. Syncs the active chat workspace into state.json + activity.jsonl (<5ms) so the MCP App
//    follows the active repository automatically without a separate Sidecar process.
// 2. Signals turn submission (turn_started) when @ context entries are active so non-pinned
//    selections reset cleanly in the UI after Antigravity sends the native updateModelContext pill.
// Never injects duplicate system messages into chat (always outputs {}).

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ActivityBus } from '../src/antigravity/activityBus';
import { fileUriToFsPath, normalizeFsPathKey } from '../src/antigravity/fsStore';
import { StagedContextStore } from '../src/antigravity/stagedContextStore';
import { PluginStateStore } from '../src/antigravity/trackerSession';

interface LifecycleHookStdin {
  hookEventName?: string;
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  lastUserInput?: string;
  invocationNum?: number;
  initialNumSteps?: number;
}

function resolvePluginDataDir(): string {
  const fromEnv = process.env.PLUGIN_DATA;
  if (fromEnv && !fromEnv.includes('${') && fromEnv.trim()) {
    return fromEnv.trim();
  }
  const home = os.homedir();
  const appPluginData = path.join(home, '.gemini', 'antigravity', 'plugin_data', 'open-items-tracker');
  if (fs.existsSync(appPluginData)) {
    return appPluginData;
  }
  return path.join(home, '.gemini', 'config', 'plugins_storage', 'open-items-tracker');
}

function resolveActiveWorkspaceRoot(payload: LifecycleHookStdin): string | undefined {
  const candidates: string[] = [];
  if (Array.isArray(payload.workspacePaths)) {
    for (const p of payload.workspacePaths) {
      if (typeof p === 'string' && p.trim()) {
        candidates.push(p.trim());
      }
    }
  }
  if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
    candidates.push(payload.cwd.trim());
  }
  for (const raw of candidates) {
    const fsPath = fileUriToFsPath(raw);
    if (fsPath && fs.existsSync(fsPath)) {
      try {
        if (fs.statSync(fsPath).isDirectory()) {
          return path.resolve(fsPath);
        }
      } catch {
        // Skip inaccessible candidate
      }
    }
  }
  return undefined;
}

function runHook(): void {
  try {
    let rawStdin = '';
    try {
      rawStdin = fs.readFileSync(0, 'utf8');
    } catch {
      rawStdin = '';
    }

    const payload = (rawStdin.trim() ? JSON.parse(rawStdin) : {}) as LifecycleHookStdin;
    const dataDir = resolvePluginDataDir();
    const statePath = path.join(dataDir, 'state.json');
    const activityPath = path.join(dataDir, 'activity.jsonl');
    const stagedPath = path.join(dataDir, 'staged-context.json');

    const stagedStore = new StagedContextStore(stagedPath);
    const isPreInvocation = payload.hookEventName === 'PreInvocation';

    // PreInvocation fires before EVERY LLM step in an agent tool loop, not only on new user messages.
    // Ignore subsequent steps within the same turn so @ pills staged while the agent works are preserved.
    if (isPreInvocation) {
      const isNewTurn = stagedStore.recordAndCheckNewTurn({
        conversationId: payload.conversationId,
        initialNumSteps: payload.initialNumSteps,
        invocationNum: payload.invocationNum,
        lastUserInput: payload.lastUserInput,
      });
      if (!isNewTurn) {
        return;
      }
    }

    const activeRoot = resolveActiveWorkspaceRoot(payload);
    let bus: ActivityBus | undefined;
    const getBus = (): ActivityBus => {
      if (!bus) {
        bus = new ActivityBus();
        bus.attachWriter(activityPath);
      }
      return bus;
    };

    if (activeRoot) {
      const stateStore = new PluginStateStore(statePath);
      const prevRoot = stateStore.getActiveWorkspaceRoot();
      const changed = !prevRoot || normalizeFsPathKey(prevRoot) !== normalizeFsPathKey(activeRoot);
      if (changed) {
        stateStore.recordWorkspaceRoot(activeRoot);
        getBus().emitActivity({
          phase: 'done',
          domain: 'panel',
          tool: 'workspace_synced',
          summary: `Active workspace: ${path.basename(activeRoot)}`,
          workspaceRoot: activeRoot,
        });
      }
    }

    if (isPreInvocation && fs.existsSync(stagedPath)) {
      const cleared = stagedStore.consumeTurnForMcpApp({
        conversationId: payload.conversationId,
        workspacePaths: activeRoot ? [activeRoot] : payload.workspacePaths,
      });
      if (cleared) {
        getBus().emitActivity({
          phase: 'done',
          domain: 'panel',
          tool: 'turn_started',
          summary: cleared.consumed
            ? `Sent to chat: ${cleared.attachedLabels.join(', ')}`
            : `Pinned in chat: ${cleared.attachedLabels.join(', ')}`,
          workspaceRoot: cleared.workspaceRoot ?? activeRoot,
        });
      }
    }
  } catch {
    // Always fail open so hooks never block agent execution
  } finally {
    process.stdout.write('{}\n');
  }
}

runHook();
