import type { ComponentProps } from "react";

// shadcn/ui Table primitives, adapted to the workspace's Less pipeline.
export function TableContainer({ className = "", ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="table-container" className={`web-table-container ${className}`} {...props} />
  );
}

export function Table({ className = "", ...props }: ComponentProps<"table">) {
  return <table data-slot="table" className={`web-table ${className}`} {...props} />;
}

export function TableHeader(props: ComponentProps<"thead">) {
  return <thead data-slot="table-header" {...props} />;
}

export function TableBody(props: ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" {...props} />;
}

export function TableFooter(props: ComponentProps<"tfoot">) {
  return <tfoot data-slot="table-footer" {...props} />;
}

export function TableRow(props: ComponentProps<"tr">) {
  return <tr data-slot="table-row" {...props} />;
}

export function TableHead(props: ComponentProps<"th">) {
  return <th data-slot="table-head" {...props} />;
}

export function TableCell(props: ComponentProps<"td">) {
  return <td data-slot="table-cell" {...props} />;
}
