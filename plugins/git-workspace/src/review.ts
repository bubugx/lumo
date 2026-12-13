interface ReviewItem {
  id: string;
  author?: string;
  state?: string;
  createdAt?: string;
}
interface ReviewPage {
  page: number;
  items: ReviewItem[];
  error?: string;
  busy?: boolean;
  hasNext?: boolean;
}
interface CheckItem {
  status?: string;
  conclusion?: string;
}
interface CheckPage {
  page: number;
  items: CheckItem[];
  error?: string;
  busy?: boolean;
  hasNext?: boolean;
}
interface MergeRequest {
  state: string;
  draft?: boolean;
  headSha?: string;
}

export function checkState(check: CheckItem) {
  const status = (check.conclusion || check.status || "").toLowerCase();
  if (["success", "passed", "neutral", "skipped"].includes(status)) return "success";
  if (["failure", "failed", "error", "timed_out", "action_required", "cancelled"].includes(status))
    return "failed";
  return "pending";
}

export function reviewBlockReason(reviews?: ReviewPage) {
  if (!reviews) return "";
  if (reviews.error) return "评审读取失败，请在评审结论中重试。";
  if (!reviews.page || reviews.busy) return "正在读取评审结论。";
  if (reviews.hasNext) return "还有评审未加载，请在评审结论中继续加载。";
  const decisions = new Map<string, string>();
  const ordered = [...reviews.items].sort(
    (a, b) => (Date.parse(a.createdAt || "") || 0) - (Date.parse(b.createdAt || "") || 0),
  );
  for (const review of ordered) {
    const state = (review.state || "").toLowerCase();
    if (["approved", "changes_requested", "dismissed"].includes(state))
      decisions.set(review.author || review.id, state);
  }
  return [...decisions.values()].includes("changes_requested")
    ? "有评审要求修改，请处理后再合并。"
    : "";
}

export function mergeBlockReason(request: MergeRequest, checks: CheckPage, reviews?: ReviewPage) {
  if (!["open", "opened"].includes(request.state)) return "此请求已关闭或合并，不能再次合并。";
  if (request.draft) return "草稿尚未准备就绪，暂不能合并。";
  if (!request.headSha) return "尚未读取到来源提交，请刷新请求详情。";
  if (checks.error) return "检查读取失败，请重试后再合并。";
  if (!checks.page || checks.busy) return "正在读取检查结果。";
  if (checks.hasNext) return "还有检查未加载，请在检查页面继续加载。";
  if (checks.items.some((check) => checkState(check) === "failed"))
    return "有检查失败，请修复并通过检查后再合并。";
  if (checks.items.some((check) => checkState(check) === "pending"))
    return "检查仍在进行，请等待结果后再合并。";
  return reviewBlockReason(reviews);
}
