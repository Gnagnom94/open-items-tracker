// ── Shared webview helpers ───────────────────────────────────────────────────
// Used by the backlog view (webviewMain), the decisions view and the inbox view.
// Browser-only: no Node.js, no VS Code API besides the webview bridge.

export interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): Record<string, unknown> | undefined;
  setState(state: Record<string, unknown>): void;
}

declare const acquireVsCodeApi: (() => VsCodeApi) | undefined;

const nativeVsCodeApi: VsCodeApi | undefined =
  typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : undefined;

function resolveHostBridge(): VsCodeApi {
  if (nativeVsCodeApi) {
    return nativeVsCodeApi;
  }
  const customBridge = (globalThis as { __OIT_BRIDGE__?: VsCodeApi }).__OIT_BRIDGE__;
  if (customBridge) {
    return customBridge;
  }
  return {
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  };
}

/** The webview bridge. Uses acquireVsCodeApi() in VS Code or __OIT_BRIDGE__ in Antigravity Sidecar. */
export const vscode: VsCodeApi = {
  postMessage: (msg: unknown) => resolveHostBridge().postMessage(msg),
  getState: () => resolveHostBridge().getState(),
  setState: (state: Record<string, unknown>) => resolveHostBridge().setState(state),
};

export function post(command: string, payload: Record<string, unknown> = {}): void {
  vscode.postMessage({ command, ...payload });
}

export function esc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r/g, '&#13;');
}

/** Turn `[text](target)` into clickable links (target opened by the host). Input must be escaped. */
export function renderMarkdownLinks(escaped: string): string {
  const linkRe = new RegExp('\\[([^\\]]+)\\]\\(([^)]+)\\)', 'g');
  const lineRe = new RegExp('^L(\\d+)(?:-L?(\\d+))?$');
  return escaped.replace(linkRe, function (_match: string, text: string, target: string) {
    const safeTarget = target.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
    let tooltip = safeTarget;
    const hashIdx = safeTarget.indexOf('#');
    if (hashIdx > 0) {
      const filePart = safeTarget.substring(0, hashIdx);
      const fragment = safeTarget.substring(hashIdx + 1);
      const lineMatch = fragment.match(lineRe);
      if (lineMatch) {
        tooltip = filePart + ' — line' + (lineMatch[2] ? 's ' + lineMatch[1] + '-' + lineMatch[2] : ' ' + lineMatch[1]);
      }
    }
    return '<a href="#" class="item-link" data-link-target="' + esc(safeTarget) + '" title="' + esc(tooltip) + '">' + text + '</a>';
  });
}

/** Links rendered by renderMarkdownLinks open through the host. Returns true when handled. */
export function handleLinkClick(e: Event): boolean {
  const link = (e.target as HTMLElement).closest('.item-link') as HTMLElement | null;
  if (!link) { return false; }
  e.preventDefault();
  e.stopPropagation();
  post('openLink', { target: link.getAttribute('data-link-target') });
  return true;
}

/** Inline markdown: links, `code`, **bold**. */
function renderInline(text: string): string {
  return renderMarkdownLinks(esc(text))
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * Small markdown renderer for ADR sections: paragraphs, `-`/`*` bullet lists,
 * numbered lists, inline links, code and bold. Everything else stays text.
 */
export function renderMarkdownBlock(text: string): string {
  const blocks: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length) { blocks.push('<p>' + paragraph.map(renderInline).join('<br>') + '</p>'); }
    paragraph = [];
  };
  const flushList = (): void => {
    if (list) { blocks.push('<' + list.tag + '>' + list.items.map(function (i) { return '<li>' + renderInline(i) + '</li>'; }).join('') + '</' + list.tag + '>'); }
    list = null;
  };

  text.split('\n').forEach(function (raw) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      flushParagraph();
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag: tag, items: [] }; }
      list.items.push((bullet || numbered)![1]);
      return;
    }
    if (!line.trim()) { flushParagraph(); flushList(); return; }
    flushList();
    paragraph.push(line.trim());
  });
  flushParagraph();
  flushList();
  return blocks.join('');
}

export function showAddInput(container: HTMLElement, placeholder: string, onConfirm: (text: string) => void): void {
  const existing = container.querySelector('.add-input-wrapper');
  if (existing) { existing.remove(); return; }
  const wrapper = document.createElement('div');
  wrapper.className = 'add-input-wrapper';
  const input = document.createElement('input');
  input.type = 'text'; input.className = 'inline-edit-input'; input.placeholder = placeholder;
  wrapper.appendChild(input); container.appendChild(wrapper); input.focus();
  let done = false;
  function finish(save: boolean): void {
    if (done) { return; } done = true;
    const text = input.value.trim();
    wrapper.remove();
    if (save && text) { onConfirm(text); }
  }
  input.addEventListener('blur', function () { finish(false); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { finish(false); }
  });
}

export interface InlineEditOptions {
  /** Re-render the element after editing (default: plain text). */
  render?: (text: string) => string;
  /** Multi-line: Enter adds a line, Ctrl/Cmd+Enter saves. Empty text is allowed. */
  multiline?: boolean;
  placeholder?: string;
}

/** Replace an element with a textarea; save on blur or Enter, cancel on Escape. */
export function startInlineEdit(
  el: HTMLElement, originalText: string, onSave: (text: string) => void, options: InlineEditOptions | ((text: string) => string) = {}
): void {
  const opts: InlineEditOptions = typeof options === 'function' ? { render: options } : options;
  const input = document.createElement('textarea');
  input.className = 'inline-edit-input' + (opts.multiline ? ' inline-edit-multiline' : '');
  input.value = originalText;
  input.rows = opts.multiline ? Math.max(4, originalText.split('\n').length + 1) : 1;
  if (opts.placeholder) { input.placeholder = opts.placeholder; }
  el.replaceChildren(input); input.focus(); input.select();
  let saved = false;
  function restore(text: string): void {
    if (opts.render) { el.innerHTML = opts.render(text); }
    else { el.textContent = text; }
  }
  function save(): void {
    if (saved) { return; } saved = true;
    const newText = opts.multiline ? input.value.replace(/\s+$/, '') : input.value.trim();
    const changed = newText !== originalText && (opts.multiline || newText.length > 0);
    if (changed) { onSave(newText); restore(newText); }
    else { restore(originalText); }
  }
  function cancel(): void { if (saved) { return; } saved = true; restore(originalText); }
  input.addEventListener('blur', save);
  input.addEventListener('keydown', function (e) {
    const submit = opts.multiline ? (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) : e.key === 'Enter';
    if (submit) { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') { input.removeEventListener('blur', save); cancel(); }
  });
}
