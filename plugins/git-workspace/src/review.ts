import { uiText } from "@lumo/ui/locale";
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
  if (reviews.error)
    return uiText(
      "评审读取失败，请在评审结论中重试。",
      "Could not read reviews. Retry from the review verdict.",
    );
  if (!reviews.page || reviews.busy) return uiText("正在读取评审结论。", "Loading review verdict.");
  if (reviews.hasNext)
    return uiText(
      "还有评审未加载，请在评审结论中继续加载。",
      "Some reviews have yet to load. Load them from the review verdict.",
    );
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
    ? uiText(
        "有评审要求修改，请处理后再合并。",
        "A review requested changes. Address them before merging.",
      )
    : "";
}

export function mergeBlockReason(request: MergeRequest, checks: CheckPage, reviews?: ReviewPage) {
  if (!["open", "opened"].includes(request.state))
    return uiText(
      "此请求已关闭或合并，不能再次合并。",
      "This request is closed or merged and cannot be merged again.",
    );
  if (request.draft)
    return uiText("草稿尚未准备就绪，暂不能合并。", "Mark the draft as ready before merging.");
  if (!request.headSha)
    return uiText(
      "尚未读取到来源提交，请刷新请求详情。",
      "The source commit is unavailable. Refresh the request details.",
    );
  if (checks.error)
    return uiText("检查读取失败，请重试后再合并。", "Could not read checks. Retry before merging.");
  if (!checks.page || checks.busy) return uiText("正在读取检查结果。", "Loading check results.");
  if (checks.hasNext)
    return uiText(
      "还有检查未加载，请在检查页面继续加载。",
      "Some checks have yet to load. Open Checks to load more.",
    );
  if (checks.items.some((check) => checkState(check) === "failed"))
    return uiText(
      "有检查失败，请修复并通过检查后再合并。",
      "Some checks failed. Fix the issues and pass the checks before merging.",
    );
  if (checks.items.some((check) => checkState(check) === "pending"))
    return uiText(
      "检查仍在进行，请等待结果后再合并。",
      "Checks are still running. Wait for their results before merging.",
    );
  return reviewBlockReason(reviews);
}
