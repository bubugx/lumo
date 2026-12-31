import { listen } from "@tauri-apps/api/event";
import { call } from "../bridge";

const invalidations = new Set([
  "collaboration.changed",
  "context.changed",
  "knowledge.changed",
  "requirements.changed",
  "designReference.changed",
  "artifact.changed",
  "resource.changed",
]);
/** Batch projection invalidations without losing a scope change.
 * Replies and streamed payloads always bypass this queue. */
class EventCoalescer {
  private pending = new Map<string, PluginMessage>();
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private deliver: (message: PluginMessage) => void) {}
  send(message: PluginMessage) {
    if (!invalidations.has(message.event)) {
      this.deliver(message);
      return;
    }
    const pending = this.pending.get(message.event);
    if (message.event === "context.changed" && pending?.detail?.scopeChanged) {
      message = { ...message, detail: { ...message.detail, scopeChanged: true } };
    }
    this.pending.set(message.event, message);
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        const messages = [...this.pending.values()];
        this.pending.clear();
        messages.forEach(this.deliver);
      }, 100);
  }
  dispose() {
    clearTimeout(this.timer);
    this.pending.clear();
  }
}

export type PluginMessage = Record<string, any>;
export type PluginBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};
type PluginLayout = {
  bounds: PluginBounds;
  visible: boolean;
  zoom: number;
  radius: number;
  passthrough: boolean;
  mirror?: boolean;
};

/** Each mount gets a new native view, process context, socket and event name.
 * Late responses can only reach the old instance, never its replacement. */
export class NativePluginTransport {
  readonly instance = crypto.randomUUID();
  private stopped = false;
  private unlisten?: () => void;
  private opening?: Promise<void>;
  private opened = false;
  private nextLayout?: PluginLayout;
  private applyingLayout?: Promise<void>;
  private closing?: Promise<void>;
  private events = new EventCoalescer((message) => this.deliver(message));

  async open(
    document: string,
    receive: (message: PluginMessage) => void,
    bounds: PluginBounds = { x: 0, y: 0, width: 1, height: 1 },
  ): Promise<void> {
    this.unlisten = await listen<PluginMessage>(`plugin-surface-${this.instance}`, (event) => {
      if (!this.stopped) receive(event.payload);
    });
    if (this.stopped) {
      this.unlisten();
      return;
    }
    this.opening = call("plugin_surface_open", {
      instance: this.instance,
      document,
      bounds,
    });
    await this.opening;
    this.opened = true;
    if (this.stopped) await this.closeNative();
  }

  send(message: PluginMessage): void {
    if (!this.stopped) this.events.send(message);
  }

  private deliver(message: PluginMessage): void {
    if (this.stopped) return;
    void call("plugin_surface_send", {
      instance: this.instance,
      message,
    }).catch(() => {});
  }

  layout(
    bounds: PluginBounds,
    visible: boolean,
    zoom: number,
    radius = 0,
    passthrough = false,
  ): Promise<void> {
    return this.queueLayout({ bounds, visible, zoom, radius, passthrough });
  }

  parkMirror(bounds: PluginBounds): Promise<void> {
    return this.queueLayout({
      bounds,
      visible: false,
      zoom: 1,
      radius: 0,
      passthrough: false,
      mirror: true,
    });
  }

  private async queueLayout(layout: PluginLayout): Promise<void> {
    this.nextLayout = layout;
    if (!this.opened) await this.opening;
    if (this.stopped) return;
    // Keep one native update in flight and replace queued pointer positions.
    // Every caller waits for the final size, including the release gesture.
    this.applyingLayout ??= this.drainLayouts();
    await this.applyingLayout;
  }

  private async drainLayouts(): Promise<void> {
    try {
      while (!this.stopped && this.nextLayout) {
        const layout = this.nextLayout;
        this.nextLayout = undefined;
        await call("plugin_surface_layout", { instance: this.instance, ...layout });
      }
    } finally {
      this.applyingLayout = undefined;
    }
  }

  async snapshot(mirror = false, snapshotWidth?: number): Promise<string | null> {
    if (!this.opened) await this.opening;
    if (this.stopped) return null;
    return call<string | null>("plugin_surface_snapshot", {
      instance: this.instance,
      ...(mirror ? { mirror } : {}),
      ...(mirror && snapshotWidth !== undefined ? { snapshotWidth } : {}),
    });
  }

  private async closeNative(): Promise<void> {
    this.closing ??= call<void>("plugin_surface_close", {
      instance: this.instance,
    }).catch(() => {});
    await this.closing;
  }

  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.nextLayout = undefined;
    this.events.dispose();
    this.unlisten?.();
    void this.opening?.catch(() => {}).then(() => this.closeNative());
  }
}

/** Browser preview only: dedicated MessagePort, without a process guarantee. */
export class PreviewPluginTransport {
  private port?: MessagePort;
  private events = new EventCoalescer((message) => this.port?.postMessage(message));
  connect(frame: HTMLIFrameElement, receive: (message: PluginMessage) => void): void {
    this.port?.close();
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.port.onmessage = (event) => receive(event.data);
    frame.contentWindow?.postMessage({ event: "runtime.connect" }, "*", [channel.port2]);
  }
  send(message: PluginMessage): void {
    this.events.send(message);
  }
  dispose(): void {
    this.events.dispose();
    this.port?.close();
  }
}
