import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/server';

// The card's side of MCP Apps (https://github.com/modelcontextprotocol/ext-apps): JSON-RPC 2.0 over
// postMessage with the assistant that shows it, as the SDK's App speaks it, and only what the card
// uses: it says hello and takes the host's context, hears the tool's input and result and changes
// to the context, calls Homing's tools through the host, opens a link, tells the model what the person
// decided, and keeps the host told how tall it is. The SDK's App checks every message against its
// schemas, which made the card ten times larger than what it shows.

/** The version of MCP Apps the card speaks, as the SDK it follows does. */
const version = '2026-01-26';
/** How long the card waits for the host to answer, as the SDK does. */
const waitAtMost = 60_000;

interface Message {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

/** The assistant showing the card, reached through the window it's in. */
export class Host {
  ontoolinput?: (input: { arguments?: Record<string, unknown> }) => void;
  ontoolresult?: (result: CallToolResult) => void;
  onhostcontextchanged?: (context: McpUiHostContext) => void;
  private context: McpUiHostContext = {};
  private next = 0;
  private waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();

  /** Says hello, and resolves once the host has answered with its context. */
  async connect(): Promise<void> {
    window.addEventListener('message', (event) => {
      if (event.source === window.parent && (event.data as Message | null)?.jsonrpc === '2.0') this.receive(event.data as Message);
    });
    const answer = (await this.request('ui/initialize', { appInfo: { name: 'Homing', version: '1' }, appCapabilities: {}, protocolVersion: version })) as { hostContext?: McpUiHostContext } | undefined;
    this.context = answer?.hostContext ?? {};
    this.post({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    this.keepSized();
  }

  getHostContext(): McpUiHostContext {
    return this.context;
  }

  callServerTool(params: { name: string; arguments: Record<string, unknown> }): Promise<CallToolResult> {
    return this.request('tools/call', params) as Promise<CallToolResult>;
  }

  openLink(params: { url: string }): Promise<unknown> {
    return this.request('ui/open-link', params);
  }

  updateModelContext(params: { content: { type: 'text'; text: string }[] }): Promise<unknown> {
    return this.request('ui/update-model-context', params);
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.waiting.get(id)?.reject(new Error(`${method} timed out`)), waitAtMost);
      const settle = <T>(fn: (value: T) => void) => (value: T) => (clearTimeout(timer), this.waiting.delete(id), fn(value));
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      this.post({ jsonrpc: '2.0', id, method, params });
    });
  }

  private receive(message: Message) {
    if (message.method === undefined) {
      const waiting = typeof message.id === 'number' ? this.waiting.get(message.id) : undefined;
      if (message.error) waiting?.reject(new Error(message.error.message));
      else waiting?.resolve(message.result);
    } else if (message.id !== undefined) {
      // Of what the host asks, the card only answers that it's there, and that it's done when the host lets it go.
      const known = message.method === 'ping' || message.method === 'ui/resource-teardown';
      this.post(known ? { jsonrpc: '2.0', id: message.id, result: {} } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
    } else if (message.method === 'ui/notifications/tool-input') {
      this.ontoolinput?.(message.params as { arguments?: Record<string, unknown> });
    } else if (message.method === 'ui/notifications/tool-result') {
      this.ontoolresult?.(message.params as unknown as CallToolResult);
    } else if (message.method === 'ui/notifications/host-context-changed') {
      this.context = { ...this.context, ...message.params };
      this.onhostcontextchanged?.(message.params as McpUiHostContext);
    }
  }

  private post(message: Message) {
    window.parent.postMessage(message, '*');
  }

  /** Tells the host the card's size whenever it changes, as the SDK does, so it's shown whole. */
  private keepSized() {
    let pending = false;
    let [width, height] = [0, 0];
    const measure = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const root = document.documentElement;
        const before = root.style.height;
        root.style.height = 'max-content';
        const tall = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = before;
        const wide = Math.ceil(window.innerWidth);
        if (wide === width && tall === height) return;
        [width, height] = [wide, tall];
        this.post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width, height } });
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    observer.observe(document.body);
  }
}

/** The host's light or dark theme, on the document. */
export function applyDocumentTheme(theme: NonNullable<McpUiHostContext['theme']>) {
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
}

/** The host's colors, font and corners, as CSS variables on the document. */
export function applyHostStyleVariables(variables: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(variables)) if (value !== undefined) document.documentElement.style.setProperty(name, value);
}

/** The host's own fonts, once. */
export function applyHostFonts(fonts: string) {
  if (document.getElementById('__mcp-host-fonts')) return;
  const style = document.createElement('style');
  style.id = '__mcp-host-fonts';
  style.textContent = fonts;
  document.head.appendChild(style);
}
