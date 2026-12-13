import { LoaderCircle } from "lucide-react";

export function LoadingState({ label = "正在加载…", overview = false }) {
  return (
    <div
      className={`admin-loading ${overview ? "overview-loading" : ""}`}
      role="status"
      aria-label={label}
    >
      {overview && (
        <div className="metric-grid" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => (
            <div className="card skeleton-metric" key={i}>
              <span className="skeleton skeleton-label" />
              <span className="skeleton skeleton-number" />
              <span className="skeleton skeleton-caption" />
            </div>
          ))}
        </div>
      )}
      <div className="loading-placeholder">
        <LoaderCircle size={20} className="lumo-button-spinner" aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </div>
    </div>
  );
}

export function TableLoadingRows({ columns = 5 }) {
  return (
    <>
      {Array.from({ length: 4 }, (_, row) => (
        <tr className="skeleton-row" key={row} aria-hidden="true">
          {Array.from({ length: columns }, (_, column) => (
            <td key={column}>
              <span className="skeleton" />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}
