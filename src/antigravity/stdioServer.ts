// Lightweight, zero-dependency Model Context Protocol (MCP) Stdio JSON-RPC 2.0 server.
// Supports tools (including SEP-1865 _meta / structuredContent) and resources (ui:// and oit://).

import type { Readable, Writable } from 'stream';

export interface McpToolSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: McpToolSchema;
  _meta?: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface McpResourceItem {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}

export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string;
  text: string;
  _meta?: Record<string, unknown>;
}

export interface McpServerOptions {
  name: string;
  version: string;
  tools: readonly McpToolDefinition[];
  listResources?: () => Promise<McpResourceItem[]> | McpResourceItem[];
  resourceTemplates?: readonly McpResourceTemplate[];
  readResource?: (uri: string) => Promise<McpResourceContent | undefined> | McpResourceContent | undefined;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

export class McpStdioServer {
  private readonly toolMap = new Map<string, McpToolDefinition>();
  private buffer = '';

  constructor(private readonly options: McpServerOptions) {
    for (const tool of options.tools) {
      this.toolMap.set(tool.name, tool);
    }
  }

  public connect(input: Readable, output: Writable): void {
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.drainBuffer(output);
    });
  }

  public async handleMessage(rawJson: string): Promise<Record<string, unknown> | undefined> {
    let msg: JsonRpcRequest;
    try {
      msg = JSON.parse(rawJson) as JsonRpcRequest;
    } catch {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      };
    }

    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && typeof msg === 'object' && 'id' in msg ? (msg.id ?? null) : null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const isNotification = !('id' in msg) || msg.id === undefined;
    if (isNotification) {
      return undefined;
    }

    const id = msg.id ?? null;
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

    switch (msg.method) {
      case 'initialize': {
        const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = SUPPORTED_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        const capabilities: Record<string, unknown> = { tools: {} };
        if (this.options.listResources || this.options.readResource) {
          capabilities.resources = {};
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities,
            serverInfo: {
              name: this.options.name,
              version: this.options.version,
            },
          },
        };
      }
      case 'ping': {
        return { jsonrpc: '2.0', id, result: {} };
      }
      case 'tools/list': {
        const tools = this.options.tools.map(t => {
          const entry: Record<string, unknown> = {
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          };
          if (t.title) {
            entry.title = t.title;
          }
          if (t._meta) {
            entry._meta = t._meta;
          }
          return entry;
        });
        return { jsonrpc: '2.0', id, result: { tools } };
      }
      case 'resources/list': {
        const resources = this.options.listResources ? await this.options.listResources() : [];
        return { jsonrpc: '2.0', id, result: { resources } };
      }
      case 'resources/templates/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: { resourceTemplates: this.options.resourceTemplates ?? [] },
        };
      }
      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : '';
        if (!uri || !this.options.readResource) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Resource not found: ${uri}` },
          };
        }
        try {
          const content = await this.options.readResource(uri);
          if (!content) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: `Resource not found: ${uri}` },
            };
          }
          return { jsonrpc: '2.0', id, result: { contents: [content] } };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32603, message },
          };
        }
      }
      case 'tools/call': {
        const toolName = typeof params.name === 'string' ? params.name : '';
        const tool = this.toolMap.get(toolName);
        if (!tool) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          };
        }
        const rawArgs = params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
        try {
          const outputData = await tool.handler(rawArgs);
          const result: McpToolResult = this.isMcpToolResult(outputData)
            ? outputData
            : {
                content: [{
                  type: 'text',
                  text: typeof outputData === 'string' ? outputData : JSON.stringify(outputData, null, 2),
                }],
              };
          return { jsonrpc: '2.0', id, result };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }],
              isError: true,
            },
          };
        }
      }
      default: {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        };
      }
    }
  }

  private drainBuffer(output: Writable): void {
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) {
        void this.handleMessage(line).then(response => {
          if (response) {
            output.write(JSON.stringify(response) + '\n');
          }
        });
      }
      newlineIndex = this.buffer.indexOf('\n');
    }
  }

  private isMcpToolResult(val: unknown): val is McpToolResult {
    return Boolean(
      val &&
      typeof val === 'object' &&
      Array.isArray((val as { content?: unknown }).content)
    );
  }
}
