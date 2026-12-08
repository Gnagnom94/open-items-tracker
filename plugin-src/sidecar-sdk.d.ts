// Ambient TypeScript declarations for Antigravity's built-in sidecar_sdk and /preload.js bridge.
// Do NOT add top-level export statements so this file remains ambient.

declare module 'sidecar_sdk' {
  export class Response {
    body: string | Uint8Array;
    contentType: string;
    status: number;
    headers?: Record<string, string>;
    constructor(
      body: string | Uint8Array,
      options?: { contentType?: string; status?: number; headers?: Record<string, string> }
    );
  }

  export class SidecarApp {
    readonly config: {
      projectId?: string;
      conversationId?: string;
    };
    constructor();
    page(routePath: string, handler: () => string | Response | Promise<string | Response>): void;
    api(
      routePath: string,
      handler: (data: Record<string, unknown>) => unknown | Promise<unknown>,
      method?: string
    ): void;
    sendMessage(
      conversationId: string,
      message: string,
      options?: { title?: string; projectId?: string }
    ): Record<string, unknown>;
    startConversation(
      message: string,
      options?: { model?: string; projectId?: string }
    ): Record<string, unknown>;
    getConversationMetadata(conversationId: string): Record<string, unknown>;
    run(): Promise<unknown>;
    close(): Promise<void>;
  }
}

interface SidecarWindowBridge {
  readonly conversationId?: string | null;
  fetch(url: string, options?: RequestInit): Promise<globalThis.Response>;
  getWorkspaceUris(): Promise<string[]>;
  onWorkspaceChange(listener: (uris: string[]) => void): () => void;
  agent: {
    sendMessage(message: string, conversationId?: string): Promise<Record<string, unknown>>;
    startConversation(message: string, title?: string): Promise<Record<string, unknown>>;
    getConversationMetadata(conversationId: string): Promise<Record<string, unknown>>;
  };
  ui: {
    toggleAuxPane(request: { tabType: string; uri: string }): void;
    toggleConversation(conversationId: string, options?: Record<string, unknown>): void;
    addArtifactComment(params: {
      uri?: string;
      comment?: string;
      selection?: string;
      pageTitle?: string;
    }): void;
  };
}

interface Window {
  sidecar?: SidecarWindowBridge;
}
