type GraphEdge = { from: number; to: number; color: number; top?: boolean; through?: boolean };
type Lane = { sha: string; color: number };

export type GitCommit = {
  sha: string;
  parents: string[];
  subject: string;
  author: string;
  date: string;
  refs: string;
};

// Carry pending parents down their current lane. A merge places its secondary
// parents in free lanes and a convergence connects them back to one node.
export function graphRows<T extends { sha: string; parents: string[] }>(commits: readonly T[]) {
  let pending: (Lane | null)[] = [];
  let nextColor = 0;
  return commits.map((commit) => {
    const previous = pending;
    pending = previous.map((lane) => lane && { ...lane });
    let column = previous.findIndex((lane) => lane?.sha === commit.sha);
    const place = () => {
      const gap = pending.indexOf(null);
      return gap === -1 ? pending.length : gap;
    };
    if (column === -1) column = place();
    const color = previous[column]?.color ?? nextColor++;
    const edges = previous.flatMap<GraphEdge>((lane, index) => {
      if (!lane) return [];
      if (lane.sha === commit.sha) {
        pending[index] = null;
        return [{ from: index, to: column, color: lane.color, top: true }];
      }
      return [{ from: index, to: index, color: lane.color, through: true }];
    });
    commit.parents.forEach((sha, index) => {
      const existing = pending.findIndex((lane) => lane?.sha === sha);
      const target =
        existing !== -1 ? existing : index === 0 && !pending[column] ? column : place();
      const parentColor = pending[target]?.color ?? (index === 0 ? color : nextColor++);
      pending[target] = { sha, color: parentColor };
      edges.push({ from: column, to: target, color: parentColor });
    });
    const width = Math.max(previous.length, pending.length, column + 1);
    while (pending.at(-1) === null) pending.pop();
    return { ...commit, column, color, width, edges };
  });
}
