import { listen } from "@tauri-apps/api/event";
import type { DeviceSocket } from "@lumo/protocol/device-channel";
import { call } from "./bridge";
/** Pairing servers are user-selected; use the native transport rather than
 * expanding WebView CSP to arbitrary network origins. One identity per socket
 * fences reconnects and keeps target-device and controller channels separate. */
export class NativeDeviceSocket implements DeviceSocket {
  readyState = 0;
  onopen: DeviceSocket["onopen"] = null;
  onmessage: DeviceSocket["onmessage"] = null;
  onerror: DeviceSocket["onerror"] = null;
  onclose: DeviceSocket["onclose"] = null;
  private id = crypto.randomUUID();
  private unlisten?: () => void;
  private sending = Promise.resolve();
  constructor(url: string) {
    void this.open(url);
  }
  private async open(url: string) {
    try {
      const unlisten = await listen<{
        id: string;
        text?: string;
        code?: number;
        reason?: string;
      }>("device-controller-socket", ({ payload }) => {
        if (payload.id !== this.id || this.readyState === 3) return;
        if (typeof payload.text === "string")
          this.onmessage?.(new MessageEvent("message", { data: payload.text }));
        else this.finish(payload.code || 1006, payload.reason || "");
      });
      if (this.readyState === 3) {
        unlisten();
        return;
      }
      this.unlisten = unlisten;
      await call("device_socket_open", { id: this.id, url });
      if (this.readyState === 3) {
        void call("device_socket_close", { id: this.id }).catch(() => {});
        return;
      }
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    } catch {
      if (this.readyState !== 3) {
        this.onerror?.(new Event("error"));
        this.finish(1006, "无法连接中继");
      }
    }
  }
  send(text: string) {
    if (this.readyState !== 1) throw new Error("设备连接不可用");
    this.sending = this.sending
      .then(() => call<void>("device_socket_send", { id: this.id, text }))
      .catch(() => {
        if (this.readyState !== 3) {
          this.onerror?.(new Event("error"));
          this.finish(1006, "中继发送失败");
        }
      });
  }
  close() {
    this.finish(1000, "");
  }
  private finish(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.unlisten?.();
    this.unlisten = undefined;
    void call("device_socket_close", { id: this.id }).catch(() => {});
    this.onclose?.(new CloseEvent("close", { code, reason }));
  }
}
