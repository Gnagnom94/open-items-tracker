// Unified MCP Stdio server + MCP App UI host for Open Items Tracker.
// Bundled into mcp/server.mjs and launched via node by Antigravity's plugin loader.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { McpStdioServer } from '../src/antigravity/stdioServer';
import {
  listTrackerResources,
  readTrackerResource,
  TRACKER_RESOURCE_TEMPLATES,
} from '../src/antigravity/trackerMcpResources';
import { createTrackerMcpTools } from '../src/antigravity/trackerMcpTools';
import { PluginStateStore, TrackerSession } from '../src/antigravity/trackerSession';

declare const __PLUGIN_VERSION__: string;

function parseDataDirArg(argv: readonly string[]): string {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val && !val.includes('${')) {
        return val;
      }
    }
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins_storage', 'open-items-tracker');
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appHtmlPath = process.env.OIT_APP_HTML_PATH || path.join(currentDir, 'app.html');

function loadAppHtml(): string {
  return fs.readFileSync(appHtmlPath, 'utf8');
}

const dataDir = parseDataDirArg(process.argv.slice(2));
const stateStore = new PluginStateStore(path.join(dataDir, 'state.json'));
const session = new TrackerSession(stateStore);
session.activityBus.attachWriter(path.join(dataDir, 'activity.jsonl'), { watchExternal: true });
const tools = createTrackerMcpTools(session);

const server = new McpStdioServer({
  name: 'open-items-tracker',
  version: typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : '0.7.0',
  tools,
  listResources: () => listTrackerResources(),
  resourceTemplates: TRACKER_RESOURCE_TEMPLATES,
  readResource: (uri) => readTrackerResource(uri, session, loadAppHtml),
});

server.connect(process.stdin, process.stdout);
