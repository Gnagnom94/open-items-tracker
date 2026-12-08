// Antigravity PreInvocation lifecycle hook for Open Items Tracker.
// Injects @ pieces and Implementation-Plan-style user comments queued in the Side Pane
// into the user's chat turn ONLY when the user submits a message in chat.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ActivityBus } from '../src/antigravity/activityBus';
import { StagedContextStore } from '../src/antigravity/stagedContextStore';

interface PreInvocationStdin {
  conversationId?: string;
  workspacePaths?: string[];
  lastUserInput?: string;
  invocationNum?: number;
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

function runHook(): void {
  try {
    const dataDir = resolvePluginDataDir();
    const stagedFile = path.join(dataDir, 'staged-context.json');

    // Fast-path (<3ms): nothing staged on disk
    if (!fs.existsSync(stagedFile)) {
      process.stdout.write('{}\n');
      return;
    }

    let rawStdin = '';
    try {
      rawStdin = fs.readFileSync(0, 'utf8');
    } catch {
      rawStdin = '';
    }

    const payload = (rawStdin.trim() ? JSON.parse(rawStdin) : {}) as PreInvocationStdin;
    const store = new StagedContextStore(stagedFile);
    const consumed = store.consumeForPreInvocation({
      conversationId: payload.conversationId,
      workspacePaths: payload.workspacePaths,
      lastUserInput: payload.lastUserInput,
    });

    if (!consumed) {
      process.stdout.write('{}\n');
      return;
    }

    // Notify open Side Pane via activity.jsonl (<5ms) so @ badges clear automatically
    const bus = new ActivityBus();
    bus.attachWriter(path.join(dataDir, 'activity.jsonl'));
    bus.emitActivity({
      phase: 'done',
      domain: 'panel',
      tool: 'context_attached',
      summary: consumed.consumed
        ? `Attached to chat: ${consumed.attachedLabels.join(', ')}`
        : `Included pinned context: ${consumed.attachedLabels.join(', ')}`,
      workspaceRoot: consumed.workspaceRoot,
    });

    const out = {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: consumed.systemMessage,
            metadata: {
              user_markdown: consumed.userMarkdown,
            },
          },
        },
      ],
    };
    process.stdout.write(JSON.stringify(out) + '\n');
  } catch {
    process.stdout.write('{}\n');
  }
}

runHook();
