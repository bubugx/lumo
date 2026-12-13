export interface PluginRuntime {
  invoke<T = any>(method: string, args?: Record<string, unknown>): Promise<T>;
  on(event: string, callback: (...args: any[]) => void): () => void;
  isRuntime?: boolean;
  tools?: { handle(command: string, handler: (...args: any[]) => unknown): () => void };
}
declare global {
  var lumo: PluginRuntime | undefined;
  interface Window {
    lumo: PluginRuntime;
  }
}
