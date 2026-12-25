import { useEffect, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Ellipsis } from "lucide-react";
import "./admin-pagination.less";

export const DEFAULT_PAGE_SIZE = 10;
const sizes = [DEFAULT_PAGE_SIZE, 20, 50, 100];

type PaginationProps = {
  total: number;
  page: number;
  pageSize: number;
  onChange: (page: number, pageSize: number) => void;
  disabled?: boolean;
  label?: string;
};

export function AdminPagination({
  total,
  page,
  pageSize,
  onChange,
  disabled,
  label = "分页",
}: PaginationProps) {
  if (!total) return null;
  const last = Math.ceil(total / pageSize);
  const start = last <= 7 ? 1 : Math.max(1, Math.min(page - 2, last - 4));
  const end = last <= 7 ? last : start + 4;
  const changePage = (value: number) => onChange(value, pageSize);
  const pageButton = (value: number) => (
    <button
      key={value}
      type="button"
      disabled={disabled}
      aria-label={`第 ${value} 页`}
      aria-current={value === page ? "page" : undefined}
      onClick={() => changePage(value)}
    >
      {value}
    </button>
  );
  return (
    <nav className="admin-pagination" aria-label={label}>
      <span className="admin-pagination-total">共 {total} 条</span>
      <div className="admin-pagination-controls">
        <div className="admin-pagination-pages">
          <button
            type="button"
            disabled={disabled || page <= 1}
            aria-label="上一页"
            onClick={() => changePage(page - 1)}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          {start > 1 && pageButton(1)}
          {start > 2 && (
            <button
              type="button"
              className="pagination-jump"
              disabled={disabled}
              aria-label="向前跳转 5 页"
              onClick={() => changePage(Math.max(1, page - 5))}
            >
              <Ellipsis size={16} aria-hidden="true" />
            </button>
          )}
          {Array.from({ length: end - start + 1 }, (_, index) => pageButton(start + index))}
          {end < last - 1 && (
            <button
              type="button"
              className="pagination-jump"
              disabled={disabled}
              aria-label="向后跳转 5 页"
              onClick={() => changePage(Math.min(last, page + 5))}
            >
              <Ellipsis size={16} aria-hidden="true" />
            </button>
          )}
          {end < last && pageButton(last)}
          <button
            type="button"
            disabled={disabled || page >= last}
            aria-label="下一页"
            onClick={() => changePage(page + 1)}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
        <label className="admin-pagination-size">
          <select
            aria-label="每页条数"
            value={pageSize}
            disabled={disabled}
            onChange={(event) => onChange(1, Number(event.target.value))}
          >
            {sizes.map((size) => (
              <option value={size} key={size}>
                {size} 条/页
              </option>
            ))}
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </label>
      </div>
    </nav>
  );
}

export function useListPagination<T>(rows: T[], resetKey = "") {
  const [cursor, setCursor] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE, resetKey });
  const { pageSize } = cursor;
  const last = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = cursor.resetKey === resetKey ? Math.min(cursor.page, last) : 1;
  useEffect(() => {
    if (cursor.page !== page || cursor.resetKey !== resetKey)
      setCursor({ page, pageSize, resetKey });
  }, [cursor.page, cursor.resetKey, page, pageSize, resetKey]);
  const changePage = (next: number, size = pageSize) =>
    setCursor({ page: next, pageSize: size, resetKey });
  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize),
    pagination: { total: rows.length, page, pageSize, onChange: changePage },
    changePage,
  };
}
