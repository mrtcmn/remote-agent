import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, RotateCw, SquareCode, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';

/** Electrobun's <electrobun-webview> element — only the members we call. */
interface WebviewTag extends HTMLElement {
  loadURL(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  togglePassthrough(enable?: boolean): void;
  executeJavascript(js: string): void;
  on(event: string, listener: (e: CustomEvent) => void): void;
  off(event: string, listener: (e: CustomEvent) => void): void;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'electrobun-webview': React.HTMLAttributes<HTMLElement> & {
        ref?: React.Ref<WebviewTag>;
        src?: string;
        renderer?: 'cef' | 'native';
        preload?: string;
        masks?: string;
      };
    }
  }
}

/**
 * Draws a pointer where the mouse moves or clicks, but only while
 * window.__raAgentUntil is in the future — set by the host while the agent runs
 * agent-browser (CDP input looks exactly like the user's own mouse). Built with
 * DOM calls, not innerHTML, so Trusted Types pages accept it; aria-hidden keeps it
 * out of snapshots.
 */
const CURSOR_JS = `(() => {
  if (window.__raCursor) return;
  const ns = 'http://www.w3.org/2000/svg';
  const c = document.createElement('div');
  c.setAttribute('aria-hidden', 'true');
  c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;opacity:0;transition:transform .2s ease-out,opacity .6s';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '20'); svg.setAttribute('height', '20'); svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 2l16 10.5-7 1.5-3.5 7z');
  path.setAttribute('fill', '#0ea5e9'); path.setAttribute('stroke', 'white');
  path.setAttribute('stroke-width', '1.5'); path.setAttribute('stroke-linejoin', 'round');
  svg.append(path); c.append(svg);
  document.documentElement.append(c);
  window.__raCursor = c;
  let idle;
  const byAgent = () => (window.__raAgentUntil || 0) > Date.now();
  const show = (e) => {
    c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
    c.style.opacity = '1';
    clearTimeout(idle);
    idle = setTimeout(() => { c.style.opacity = '0'; }, 2500);
  };
  addEventListener('mousemove', (e) => { if (byAgent()) show(e); }, true);
  addEventListener('mousedown', (e) => {
    if (!byAgent()) return;
    show(e);
    const r = document.createElement('div');
    r.setAttribute('aria-hidden', 'true');
    r.style.cssText = 'position:fixed;width:24px;height:24px;border:2px solid #0ea5e9;border-radius:50%;z-index:2147483647;pointer-events:none;transition:transform .5s,opacity .5s;left:' + (e.clientX - 12) + 'px;top:' + (e.clientY - 12) + 'px';
    document.documentElement.append(r);
    requestAnimationFrame(() => { r.style.transform = 'scale(2)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 600);
  }, true);
})();`;

/** Electrobun stops the whole app when a view gets a URL that it cannot parse. */
export const safeUrl = (raw: string): string | null => {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};

const NET_KEY = 'ra.panel-net-local';

interface PanelProps {
  url: string;
  /** Changes on every open_browser call, so a repeat of the same URL reloads it. */
  openedAt: number;
  /** Until when the agent is driving (server clock, same machine); the cursor shows only then. */
  agentUntil?: number;
  /** Can the agent reach this panel? `none`: its machine has no path back to this desktop. */
  viewer?: 'local' | 'remote' | 'none';
  /** While the panel edge is dragged, the native view lets the mouse through. */
  resizing: boolean;
  onClose: () => void;
}

/**
 * The panel of a session. For a session on another machine, the panel's traffic
 * goes through that machine (the API's panel proxy), so `localhost` is the
 * machine of the session. The switch in the header changes it to this Mac.
 */
export function NativeBrowser(props: PanelProps & { machine?: { id: string; name: string } }) {
  const { machine } = props;
  const [onThisMac, setOnThisMac] = useState(() => {
    try { return localStorage.getItem(NET_KEY) === '1'; } catch { return false; }
  });
  const route = machine && !onThisMac ? machine.id : null;
  /** The route the proxy has now; undefined while the change is on its way. */
  const [active, setActive] = useState<string | null | undefined>(undefined);
  // The page the user is on, so a network change loads it again and not the first URL.
  const last = useRef({ at: props.openedAt, url: props.url });
  if (last.current.at !== props.openedAt) last.current = { at: props.openedAt, url: props.url };

  useEffect(() => {
    let live = true;
    setActive(undefined);
    // The view must not load before the proxy has the route.
    api.setPanelNetwork(route).catch(() => {}).then(() => { if (live) setActive(route); });
    return () => { live = false; };
  }, [route]);

  if (active === undefined) return <div className="h-full" />;
  return (
    <Panel
      key={active ?? 'self'}
      {...props}
      startUrl={last.current.url}
      onAddress={(url) => { last.current.url = url; }}
      network={machine && {
        label: onThisMac ? 'this Mac' : machine.name,
        toggle: () => {
          try { onThisMac ? localStorage.removeItem(NET_KEY) : localStorage.setItem(NET_KEY, '1'); } catch {}
          setOnThisMac(!onThisMac);
        },
      }}
    />
  );
}

/**
 * A click on a button of Chromium's own page dialog (alert, confirm, prompt,
 * "leave this page?") stops the whole app: the embedded Chromium calls an object
 * that is not there (SIGSEGV in NSAlert didEndAlert). So the page never opens one.
 * ponytail: confirm() answers yes and prompt() gives its default, with no dialog.
 * Draw the dialog in the app (a `dialog` event from here) when a page needs a real answer.
 */
const NO_DIALOGS_JS = `(() => {
  if (window.__raNoDialogs) return;
  window.__raNoDialogs = true;
  window.alert = (m) => console.log('[alert]', m);
  window.confirm = (m) => { console.log('[confirm]', m); return true; };
  window.prompt = (m, d) => { console.log('[prompt]', m); return d === undefined ? null : d; };
  try {
    const p = BeforeUnloadEvent.prototype;
    p.preventDefault = function () {};
    Object.defineProperty(p, 'returnValue', { get: () => '', set() {}, configurable: true });
    window.onbeforeunload = null;
    Object.defineProperty(window, 'onbeforeunload', { get: () => null, set() {}, configurable: true });
  } catch (e) {}
})();`;

const urlOf = (detail: unknown) => (typeof detail === 'string' ? detail : (detail as { url?: string })?.url ?? '');

/**
 * The agent's browser in the desktop app: a real Chromium (CEF) view that fills
 * the panel. agent-browser attaches to it over CDP, so the user watches the
 * exact page the agent drives — and can take over or inspect it.
 */
function Panel({
  url,
  openedAt,
  agentUntil = 0,
  viewer,
  resizing,
  onClose,
  startUrl,
  onAddress,
  network,
}: PanelProps & {
  startUrl: string;
  onAddress: (url: string) => void;
  network?: { label: string; toggle: () => void };
}) {
  const ref = useRef<WebviewTag>(null);
  const inspectorRef = useRef<WebviewTag>(null);
  const [address, setAddress] = useState(startUrl);
  const [invalid, setInvalid] = useState(false);
  /** The only way a URL gets to the view. */
  const load = (raw: string) => {
    const next = safeUrl(raw);
    setInvalid(!next);
    if (!next) return;
    // No view yet (the panel started with an invalid URL): this URL starts it.
    if (ref.current) ref.current.loadURL(next);
    else setInitialUrl(next);
  };
  /** DevTools frontend URL while the inspector is open. */
  const [inspector, setInspector] = useState<string | null>(null);
  const [initialUrl, setInitialUrl] = useState(() => safeUrl(startUrl));
  const onAddressRef = useRef(onAddress);
  onAddressRef.current = onAddress;
  const agentUntilRef = useRef(agentUntil);
  agentUntilRef.current = agentUntil;

  useEffect(() => {
    const view = ref.current;
    if (!view) return;
    const onNavigate = (e: CustomEvent) => {
      const next = urlOf(e.detail);
      // Not about:blank: the panel starts again from this URL after a network change.
      if (safeUrl(next)) onAddressRef.current(next);
      if (next && document.activeElement?.tagName !== 'INPUT') setAddress(next);
    };
    // Each new document needs the script and the flag again.
    // NO_DIALOGS_JS again: the preload is the early run, this one is the sure run.
    const onReady = () => view.executeJavascript(`${NO_DIALOGS_JS}window.__raAgentUntil = ${agentUntilRef.current};${CURSOR_JS}`);
    view.on('did-navigate', onNavigate);
    view.on('did-navigate-in-page', onNavigate);
    view.on('dom-ready', onReady);
    return () => {
      view.off('did-navigate', onNavigate);
      view.off('did-navigate-in-page', onNavigate);
      view.off('dom-ready', onReady);
    };
    // The view can start later, when the first URL was not valid.
  }, [initialUrl]);

  // The first URL loads through the src attribute; later opens navigate.
  const firstOpen = useRef(openedAt);
  useEffect(() => {
    if (openedAt === firstOpen.current) return;
    load(url);
    setAddress(url);
  }, [url, openedAt]);

  useEffect(() => {
    ref.current?.executeJavascript(`window.__raAgentUntil = ${agentUntil};`);
  }, [agentUntil]);

  useEffect(() => {
    ref.current?.togglePassthrough(resizing);
    inspectorRef.current?.togglePassthrough(resizing);
  }, [resizing, inspector]);

  // Electrobun's toggleDevTools looks for CDP on 9222-9232, but our CEF listens
  // on the API's CDP port, so open the frontend from that port ourselves.
  // ponytail: the inspector is a CDP page too; agent-browser switches to a new
  // page, so opening it while the agent drives can steal the agent's tab.
  const toggleInspector = async () => {
    if (inspector) return setInspector(null);
    try {
      setInspector((await api.getInspectorUrl(address)).url);
    } catch (error) {
      console.error('[NativeBrowser] inspector:', error);
    }
  };

  const go = () => {
    let next = address.trim();
    if (!next) return;
    if (!/^[a-z]+:/i.test(next)) next = `http://${next}`;
    load(next);
    setAddress(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      go();
      e.currentTarget.blur();
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border px-1.5">
        <IconButton label="Back" onClick={() => ref.current?.goBack()}><ArrowLeft className="size-3.5" /></IconButton>
        <IconButton label="Forward" onClick={() => ref.current?.goForward()}><ArrowRight className="size-3.5" /></IconButton>
        <IconButton label="Reload" onClick={() => ref.current?.reload()}><RotateCw className="size-3.5" /></IconButton>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={(e) => e.currentTarget.select()}
          spellCheck={false}
          className={cn(
            'mx-1 h-6 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring',
            invalid ? 'border-destructive' : 'border-border/60',
          )}
        />
        {network && (
          <button
            type="button"
            onClick={network.toggle}
            title="The network that this panel uses. Click to change it. The page loads again."
            className="mr-1 shrink-0 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            Network: {network.label}
          </button>
        )}
        {viewer && (
          <span
            title={viewer === 'none' ? 'The machine of this session has no path back to this desktop app.' : 'The agent can drive this panel.'}
            className={`mr-1 shrink-0 text-[10px] ${viewer === 'none' ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {viewer === 'none' ? 'Agent cannot reach this panel' : 'Agent connected'}
          </span>
        )}
        <IconButton label="Inspector" onClick={toggleInspector}><SquareCode className="size-3.5" /></IconButton>
        <IconButton label="Close browser" onClick={onClose}><X className="size-3.5" /></IconButton>
      </div>
      {!initialUrl && (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
          This URL is not valid. Type an http or https address.
        </div>
      )}
      {initialUrl && <electrobun-webview
        ref={ref}
        src={initialUrl}
        preload={NO_DIALOGS_JS}
        renderer="cef"
        // Dialogs drawn by the app would sit under the native view; cut them out.
        masks="[role=dialog]"
        // Inline, not classes: Electrobun's stylesheet pins the tag to 800x300,
        // and React 18 does not map className onto a custom element.
        style={{ display: 'block', width: '100%', flex: '1 1 0%', minHeight: 0 }}
      />}
      {inspector && (
        <electrobun-webview
          ref={inspectorRef}
          src={inspector}
          renderer="cef"
          masks="[role=dialog]"
          style={{ display: 'block', width: '100%', flex: '1 1 0%', minHeight: 0, borderTop: '1px solid hsl(var(--border))' }}
        />
      )}
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-md',
        'text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
