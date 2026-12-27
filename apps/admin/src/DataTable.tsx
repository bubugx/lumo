import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type CellContext,
  type ColumnDef,
  type Row,
  type RowData,
} from "@tanstack/react-table";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@lumo/web-shared/primitives";
import type { ComponentProps, ReactNode, Ref } from "react";

declare module "@tanstack/react-table" {
  interface ColumnMeta<TData extends RowData, TValue> {
    className?: string;
    mobileLabel?: string;
    render?: (item: TData, index: number) => ReactNode;
  }
}

export type DataColumn<T> = {
  id: string;
  header: ReactNode;
  render: (item: T, index: number) => ReactNode;
  className?: string;
  mobileLabel?: string;
};

function RenderCell<T>({ row, column }: CellContext<T, unknown>) {
  return column.columnDef.meta.render(row.original, row.index);
}

type Props<T> = {
  columns: DataColumn<T>[];
  data: T[];
  label: string;
  getRowId: (item: T) => string;
  className?: string;
  rowProps?: (row: Row<T>) => ComponentProps<"tr"> & { "data-item-id"?: number };
  tableRef?: Ref<HTMLTableElement>;
  busy?: boolean;
  emptyRows?: ReactNode;
};

export function DataTable<T>({
  columns,
  data,
  label,
  getRowId,
  className,
  rowProps,
  tableRef,
  busy,
  emptyRows,
}: Props<T>) {
  const definitions: ColumnDef<T>[] = columns.map(({ id, header, ...meta }) => ({
    id,
    header: () => header,
    cell: RenderCell,
    meta,
  }));
  const table = useReactTable({
    columns: definitions,
    data,
    getRowId,
    getCoreRowModel: getCoreRowModel(),
  });
  const rows = table.getRowModel().rows;
  return (
    <TableContainer className="table-scroll data-table-frame" aria-busy={busy}>
      <Table className={className} aria-label={label} role="table" ref={tableRef}>
        <TableHeader role="rowgroup">
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id} role="row">
              {group.headers.map((header) => (
                <TableHead
                  key={header.id}
                  scope="col"
                  role="columnheader"
                  className={header.column.columnDef.meta?.className}
                >
                  {flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody role="rowgroup">
          {rows.length === 0 && emptyRows}
          {rows.map((row) => (
            <TableRow key={row.id} role="row" {...rowProps?.(row)}>
              {row.getVisibleCells().map((cell) => {
                const meta = cell.column.columnDef.meta;
                return (
                  <TableCell
                    key={cell.id}
                    role="cell"
                    className={meta?.className}
                    data-label={meta?.mobileLabel}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
