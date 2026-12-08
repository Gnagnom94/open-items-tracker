// Antigravity Sidecar backend for Open Items Tracker (+ -> Extensions -> Open Items).
// Shares state.json, staged-context.json, and <5ms real-time activity.jsonl events with mcp/server.mjs and hooks/inject-context.mjs.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { Response, SidecarApp } from 'sidecar_sdk';
import { fsPathToFileUri } from '../src/antigravity/fsStore';
import { validateBacklogWorkspace } from '../src/antigravity/skillRulesValidator';
import type { StagedPieceInput } from '../src/antigravity/stagedContextStore';
import { resolveSafeFileUriForApp } from '../src/antigravity/trackerMcpTools';
import { PluginStateStore, TrackerSession } from '../src/antigravity/trackerSession';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

function resolveSharedPluginDataDir(): string {
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execDataDir) {
    let dir = execDataDir;
    while (dir !== path.dirname(dir)) {
      if (path.basename(dir) === 'sidecar_data') {
        const appData = path.dirname(dir);
        return path.join(appData, 'plugin_data', 'open-items-tracker');
      }
      dir = path.dirname(dir);
    }
    return path.join(execDataDir, 'plugin_data');
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins_storage', 'open-items-tracker');
}

function parseWorkspacesInput(data: Record<string, unknown>): string[] {
  if (Array.isArray(data.workspaces)) {
    return data.workspaces.map(String).filter(Boolean);
  }
  if (typeof data.workspaces === 'string' && data.workspaces.trim()) {
    return data.workspaces.split(',').map(s => s.trim()).filter(Boolean);
  }
  if (typeof data.workspaceRoot === 'string' && data.workspaceRoot.trim()) {
    return [data.workspaceRoot.trim()];
  }
  return [];
}

const sharedDataDir = resolveSharedPluginDataDir();
const stateStore = new PluginStateStore(path.join(sharedDataDir, 'state.json'));
const session = new TrackerSession(stateStore);
session.activityBus.attachWatcher(path.join(sharedDataDir, 'activity.jsonl'));

const app = new SidecarApp();

const STATIC_ASSETS: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/antigravity-theme.css': ['antigravity-theme.css', 'text/css; charset=utf-8'],
  '/webview.css': ['webview.css', 'text/css; charset=utf-8'],
  '/sidecar-client.js': ['sidecar-client.js', 'application/javascript; charset=utf-8'],
  '/webview.js': ['webview.js', 'application/javascript; charset=utf-8'],
};

for (const [route, [fileName, contentType]] of Object.entries(STATIC_ASSETS)) {
  app.page(route, () => {
    const body = fs.readFileSync(path.join(currentDir, fileName), 'utf8');
    return new Response(body, { contentType });
  });
}

async function buildSnapshotResponse(data: Record<string, unknown>) {
  const wsInputs = parseWorkspacesInput(data);
  const convId = typeof data.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : undefined;
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  const clientEtag = typeof data.etag === 'string' && data.etag.trim() ? data.etag.trim() : undefined;
  const snap = await session.computeSnapshot({
    workspaceInputs: wsInputs,
    explicitBacklogPath,
    clientEtag,
  });
  const stagedBundle = session.stagedContextStore.getBundle(convId, snap.owningRoot);
  return {
    hasFile: snap.hasFile,
    unchanged: snap.unchanged,
    etag: snap.etag,
    owningRoot: snap.owningRoot,
    backlogPath: snap.backlogPath,
    backlogFileUri: snap.backlogPath ? fsPathToFileUri(snap.backlogPath) : undefined,
    candidates: snap.candidates,
    availableWorkspaces: snap.availableWorkspaces,
    snapshot: snap.snapshot,
    stagedBundle,
    latestSeq: session.activityBus.latestSeq,
    epoch: session.activityBus.epoch,
    recentEvents: session.activityBus.getRecentEvents(15),
  };
}

app.api('/api/snapshot', (data) => buildSnapshotResponse(data), 'GET');
app.api('/api/snapshot', (data) => buildSnapshotResponse(data), 'POST');

app.api('/api/wait-events', async (data) => {
  const sinceSeq = Number(data.sinceSeq) || 0;
  const sinceEpoch = data.sinceEpoch !== undefined ? Number(data.sinceEpoch) : undefined;
  const convId = typeof data.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : undefined;
  const waitRes = await session.activityBus.waitForChange({
    sinceSeq,
    sinceEpoch,
    timeoutMs: Number(data.timeoutMs) || 8000,
  });

  const latestDoneWithFocus = [...waitRes.events].reverse().find(e => e.phase === 'done' && e.focus);
  const wsInputs = parseWorkspacesInput(data);
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  const snap = await session.computeSnapshot({
    workspaceInputs: wsInputs,
    explicitBacklogPath,
    clientEtag: latestDoneWithFocus ? undefined : (typeof data.etag === 'string' ? data.etag : undefined),
    focus: latestDoneWithFocus?.focus,
  });
  const stagedBundle = session.stagedContextStore.getBundle(convId, snap.owningRoot);

  return {
    timedOut: waitRes.timedOut,
    events: waitRes.events,
    latestSeq: waitRes.latestSeq,
    epoch: waitRes.epoch,
    hasFile: snap.hasFile,
    unchanged: snap.unchanged,
    etag: snap.etag,
    owningRoot: snap.owningRoot,
    backlogPath: snap.backlogPath,
    backlogFileUri: snap.backlogPath ? fsPathToFileUri(snap.backlogPath) : undefined,
    candidates: snap.candidates,
    availableWorkspaces: snap.availableWorkspaces,
    snapshot: snap.snapshot,
    stagedBundle,
  };
}, 'POST');

app.api('/api/context', (data) => {
  const wsInputs = parseWorkspacesInput(data);
  const convId = typeof data.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : undefined;
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  const entries = Array.isArray(data.entries) ? (data.entries as StagedPieceInput[]) : [];
  const draftEntries = Array.isArray(data.draftEntries) ? (data.draftEntries as StagedPieceInput[]) : [];
  const saved = session.stagedContextStore.saveBundleState({
    session,
    conversationId: convId,
    workspaceInputs: wsInputs,
    backlogPath: explicitBacklogPath,
    pinned: Boolean(data.pinned),
    entries,
    draftEntries,
  });
  return { ok: true, stagedBundle: saved };
}, 'POST');

app.api('/api/action', async (data) => {
  const wsInputs = parseWorkspacesInput(data);
  const convId = typeof data.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : undefined;
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  const msg = (data.msg && typeof data.msg === 'object' ? data.msg : {}) as {
    command?: string;
    [key: string]: unknown;
  };
  if (!msg.command) {
    return { ok: false, error: 'Missing command.' };
  }
  const execRes = await session.executeCommand(
    wsInputs,
    msg as { command: string; [key: string]: unknown },
    explicitBacklogPath
  );
  if (!execRes.ok) {
    return { ok: false, error: execRes.error };
  }
  const nextWsInputs = msg.command === 'selectWorkspace' && msg.workspaceRoot
    ? [String(msg.workspaceRoot)]
    : wsInputs;
  const snap = await session.computeSnapshot({
    workspaceInputs: nextWsInputs,
    explicitBacklogPath: msg.command === 'selectWorkspace' ? undefined : explicitBacklogPath,
    focus: execRes.focus,
  });
  return {
    ok: true,
    createdId: execRes.createdId,
    hasFile: snap.hasFile,
    unchanged: false,
    etag: snap.etag,
    owningRoot: snap.owningRoot,
    backlogPath: snap.backlogPath,
    backlogFileUri: snap.backlogPath ? fsPathToFileUri(snap.backlogPath) : undefined,
    candidates: snap.candidates,
    availableWorkspaces: snap.availableWorkspaces,
    snapshot: snap.snapshot,
    stagedBundle: session.stagedContextStore.getBundle(convId, snap.owningRoot),
    latestSeq: session.activityBus.latestSeq,
    epoch: session.activityBus.epoch,
  };
}, 'POST');

app.api('/api/resolve-link', (data) => {
  const wsInputs = parseWorkspacesInput(data);
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  return resolveSafeFileUriForApp(session, wsInputs, explicitBacklogPath, String(data.target ?? ''));
}, 'POST');

app.api('/api/validate', (data) => {
  const wsInputs = parseWorkspacesInput(data);
  const explicitBacklogPath = typeof data.backlogPath === 'string' && data.backlogPath.trim()
    ? data.backlogPath.trim()
    : undefined;
  const ctx = session.resolveContext(wsInputs, explicitBacklogPath);
  if (!ctx.backlogPath || !ctx.owningRoot) {
    return { ok: false, error: 'No open-items.md found in workspace.' };
  }
  const decisionFiles = session.readRawRegisterFiles(ctx.backlogPath, ctx.owningRoot);
  return validateBacklogWorkspace({
    workspaceRoot: ctx.owningRoot,
    backlogPath: ctx.backlogPath,
    decisionFiles,
  });
}, 'POST');

void app.run();
