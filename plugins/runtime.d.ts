import "react";

declare global {
  const __DESIGN_IMPORT_WORKER__: string;
}

declare module "react" {
  interface CSSProperties {
    [property: `--${string}`]: string | number;
  }
}
