interface BrowserActionArgs {
  id?: string;
  text?: string;
  url?: string;
  key?: string;
  values?: string[];
  pixels?: number;
  horizontalPixels?: number;
}

interface BrowserPickerTheme {
  scheme: string;
  colors: Record<string, string>;
}

interface Window {
  __lumoMirror?: boolean;
  __lumoBrowserEvents?: {
    faviconUrls(): string[];
    report(type: string, payload: unknown): void;
    drain(): { type: string; payload: Record<string, unknown> }[];
  };
  __lumoPicker?: {
    setActive(value: boolean, theme?: BrowserPickerTheme | null): void;
    setTheme(theme?: BrowserPickerTheme | null): void;
  };
  __lumoBrowserTools?: { run(action: string, args?: BrowserActionArgs): unknown };
}

interface MacApplication {
  activationPolicy: number;
  processIdentifier: number;
  bundleIdentifier: unknown;
  localizedName: unknown;
  active: boolean;
  activateWithOptions(options: number): boolean;
}

declare const ObjC: {
  import(framework: string): void;
  unwrap(value: unknown): any;
};
declare const $: {
  NSWorkspace: { sharedWorkspace: { runningApplications: unknown } };
};
