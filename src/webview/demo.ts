// ── Demo mode — scripted interactions for the README recordings ─────────────
// Installed only when the host sets `demoMode` (DEMO_OUTPUT_DIR in the extension
// host, i.e. `npm run record-demos`). Commands arrive as `demo:*` messages and
// run one after the other; a visible pointer glides to each target first, so a
// recording shows *where* the click happened, not only its effect.

/* c8 ignore start -- demo recording only, runs in the webview */

interface DemoMessage {
  command: string;
  selector?: string;
  /** Only elements whose text contains this string. */
  text?: string;
  /** 0-based among the matches (default 0). */
  index?: number;
  value?: string;
  /** Keystroke delay for demo:type (ms). */
  delay?: number;
  /** How demo:type ends: 'enter', 'ctrlEnter', 'blur' or 'none' (default). */
  submit?: string;
  /** demo:drag target selector, and whether to drop after it. */
  to?: string;
  after?: boolean;
  y?: number;
  /** Search inside the first visible `scope` element (containing `scopeText`). */
  scope?: string;
  scopeText?: string;
  [key: string]: unknown;
}

const POINTER_KEY = 'oit-demo-pointer';
const CAPTION_KEY = 'oit-demo-caption';
const LOADS_KEY = 'oit-demo-loads';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function visible(el: HTMLElement): boolean {
  return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
}

function query(root: ParentNode, selector: string, text?: string, index?: number): HTMLElement | null {
  const all = Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(visible);
  const matches = text ? all.filter(el => (el.textContent || '').indexOf(text) !== -1) : all;
  return matches[index || 0] || null;
}

function find(msg: DemoMessage, selector = msg.selector || ''): HTMLElement | null {
  const root = msg.scope ? query(document, msg.scope, msg.scopeText) : document;
  return root ? query(root, selector, msg.text, msg.index) : null;
}

// ── pointer ──────────────────────────────────────────────────────────────────

let pointer: HTMLElement | null = null;

function ensurePointer(): HTMLElement {
  if (pointer && document.body.contains(pointer)) { return pointer; }
  pointer = document.createElement('div');
  pointer.className = 'demo-pointer';
  pointer.innerHTML =
    '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2 L2 22 L7.5 17 L11 25.5 L14.5 24 L11 15.8 L18.5 15.8 Z" ' +
    'fill="#ffffff" stroke="#111111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(pointer);
  // Continue from where the previous page left it (a host render reloads the page).
  let start = { x: window.innerWidth * 0.6, y: window.innerHeight * 0.75 };
  try { start = JSON.parse(sessionStorage.getItem(POINTER_KEY) || '') || start; } catch { /* first page */ }
  place(start.x, start.y, false);
  return pointer;
}

function place(x: number, y: number, animate: boolean): void {
  const p = ensurePointer();
  p.classList.toggle('demo-pointer-moving', animate);
  p.style.left = x + 'px';
  p.style.top = y + 'px';
  try { sessionStorage.setItem(POINTER_KEY, JSON.stringify({ x: x, y: y })); } catch { /* not persisted */ }
}

/** Viewport height hidden by the sticky header — none inside the header itself. */
function coveredTop(el: HTMLElement): number {
  const topbar = document.querySelector('.topbar') as HTMLElement | null;
  if (!topbar || topbar.contains(el)) { return 0; }
  return Math.max(0, topbar.getBoundingClientRect().bottom);
}

/** Bring `el` to the middle of what the sticky header leaves visible. */
async function reveal(el: HTMLElement, force = false): Promise<void> {
  const covered = coveredTop(el);
  const r = el.getBoundingClientRect();
  if (!force && r.top >= covered + 8 && r.bottom <= window.innerHeight - 40) { return; }
  const room = window.innerHeight - covered;
  window.scrollBy({ top: r.top - covered - Math.max(0, (room - r.height) / 2), behavior: 'smooth' });
  await sleep(500);
}

async function pointAt(el: HTMLElement): Promise<void> {
  await reveal(el);
  const r = el.getBoundingClientRect();
  place(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2, true);
  await sleep(650);
}

async function press(): Promise<void> {
  const p = ensurePointer();
  p.classList.add('demo-pointer-press');
  await sleep(160);
  p.classList.remove('demo-pointer-press');
}

// ── caption ──────────────────────────────────────────────────────────────────

function caption(text: string): void {
  try { sessionStorage.setItem(CAPTION_KEY, text); } catch { /* not persisted */ }
  let el = document.querySelector('.demo-caption') as HTMLElement | null;
  if (!text) { if (el) { el.remove(); } return; }
  if (!el) {
    el = document.createElement('div');
    el.className = 'demo-caption';
    document.body.appendChild(el);
  }
  el.textContent = text;
}

// ── actions ──────────────────────────────────────────────────────────────────

async function click(msg: DemoMessage): Promise<void> {
  const el = find(msg);
  if (!el) { console.warn('[demo] not found:', msg.selector, msg.text || ''); return; }
  await pointAt(el);
  await press();
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  if (typeof el.focus === 'function') { el.focus(); }
  if (typeof el.click === 'function') {
    el.click();
  } else {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }
}

async function type(msg: DemoMessage): Promise<void> {
  const el = find(msg) as (HTMLInputElement | HTMLTextAreaElement | null);
  if (!el) { console.warn('[demo] not found:', msg.selector); return; }
  if (document.activeElement !== el) { await pointAt(el); await press(); el.focus(); }
  if (msg.clear !== false) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
  for (const ch of String(msg.value || '')) {
    el.value += ch;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(msg.delay || 55);
  }
  await sleep(350);
  const key = function (ctrl: boolean): void {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: ctrl, bubbles: true, cancelable: true }));
  };
  switch (msg.submit) {
    case 'enter': key(false); break;
    case 'ctrlEnter': key(true); break;
    case 'blur': el.blur(); break;
    default: return;
  }
  // blur() is a no-op when the window has no OS focus (the recorder may not):
  // deliver the event the save handlers listen to. They ignore a second one.
  if (el.isConnected) { el.dispatchEvent(new FocusEvent('blur')); }
}

async function select(msg: DemoMessage): Promise<void> {
  const el = find({ ...msg, text: undefined }) as HTMLSelectElement | null;
  if (!el) { console.warn('[demo] not found:', msg.selector); return; }
  await pointAt(el);
  await press();
  el.classList.add('demo-flash');
  el.focus();
  await sleep(300);
  el.value = String(msg.value ?? '');
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(400);
  el.classList.remove('demo-flash');
}

async function drag(msg: DemoMessage): Promise<void> {
  const from = find(msg);
  const to = find({ command: msg.command }, msg.to || '');
  if (!from || !to) { console.warn('[demo] drag: not found', msg.selector, msg.to); return; }
  const item = (from.closest('.item') || from) as HTMLElement;
  await pointAt(from);
  await press();
  from.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  const data = new DataTransfer();
  item.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
  await sleep(150);

  // Glide to the target, firing dragover on the way so the drop marker shows.
  const r = to.getBoundingClientRect();
  const y = msg.after ? r.bottom - 4 : r.top + 4;
  const x = r.left + 30;
  place(x, y, true);
  for (let i = 0; i < 6; i++) {
    await sleep(100);
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }));
  }
  await sleep(250);
  to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }));
  item.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: data }));
}

async function hover(msg: DemoMessage): Promise<void> {
  const el = find(msg);
  if (!el) { return; }
  await pointAt(el);
  el.classList.add('demo-hover');
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  if (typeof PointerEvent !== 'undefined') {
    el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  }
  setTimeout(() => el.classList.remove('demo-hover'), 1500);
}

// Legacy commands kept for older scenarios.
function legacy(msg: DemoMessage): Promise<void> | void {
  switch (msg.command) {
    case 'demo:sort': return select({ command: 'demo:select', selector: '#sortSelect', value: msg.value });
    case 'demo:filter': return click({ command: 'demo:click', selector: '.filter-btn[data-filter="' + msg.value + '"]' });
    case 'demo:search': return type({ command: 'demo:type', selector: '#searchInput', value: msg.value });
    case 'demo:fontSize': {
      const id = msg.value === 'increase' ? '#fontIncBtn' : msg.value === 'decrease' ? '#fontDecBtn' : '#fontResetBtn';
      return click({ command: 'demo:click', selector: id });
    }
    case 'demo:scroll': window.scrollTo({ top: msg.y || 0, behavior: 'smooth' }); return;
  }
}

async function run(msg: DemoMessage): Promise<void> {
  switch (msg.command) {
    case 'demo:click': return click(msg);
    case 'demo:type': return type(msg);
    case 'demo:select': return select(msg);
    case 'demo:drag': return drag(msg);
    case 'demo:hover': return hover(msg);
    case 'demo:point': {
      const el = find(msg);
      if (el) { await pointAt(el); }
      return;
    }
    case 'demo:scrollTo': {
      const el = find(msg);
      if (!el) { return; }
      if (msg.value === 'top') { window.scrollTo({ top: 0, behavior: 'smooth' }); } else { await reveal(el, true); }
      return;
    }
    case 'demo:caption': caption(String(msg.value || '')); return;
    case 'demo:probe': {
      // Debugging aid: page loads since the scenario started, scroll, active tab.
      let loads = '?';
      try { loads = sessionStorage.getItem(LOADS_KEY) || '?'; } catch { /* none */ }
      const active = document.querySelector('.tab-btn.active') as HTMLElement | null;
      const target = msg.selector ? document.querySelector(msg.selector) as HTMLElement | null : null;
      if (target && msg.scroll) { target.scrollIntoView({ block: 'center' }); }
      const se = document.scrollingElement;
      caption(String(msg.value || 'probe') + ': loads=' + loads + ' scrollY=' + Math.round(window.scrollY) +
        ' tab=' + (active ? active.getAttribute('data-tab') : '-') +
        ' se=' + (se ? se.tagName + ':' + Math.round(se.scrollTop) + '/' + se.scrollHeight : '-') +
        ' ih=' + window.innerHeight + ' bodyH=' + document.body.scrollHeight + ' bodyTop=' + Math.round(document.body.scrollTop) +
        (target ? ' t=' + Math.round(target.getBoundingClientRect().top) + (target.classList.contains('item-highlight') ? ' hl' : '') : ''));
      return;
    }
    default: return legacy(msg) || undefined;
  }
}

export function installDemoMode(): void {
  let queue: Promise<void> = Promise.resolve();
  window.addEventListener('message', function (event) {
    const msg = event.data as DemoMessage;
    if (!msg || typeof msg.command !== 'string' || msg.command.indexOf('demo:') !== 0) { return; }
    queue = queue.then(() => run(msg)).catch(err => console.warn('[demo]', err));
  });
  ensurePointer();
  try { sessionStorage.setItem(LOADS_KEY, String(Number(sessionStorage.getItem(LOADS_KEY) || '0') + 1)); } catch { /* none */ }
  // A caption survives the page reload that follows a host render.
  try { caption(sessionStorage.getItem(CAPTION_KEY) || ''); } catch { /* none */ }
}

/* c8 ignore stop */
