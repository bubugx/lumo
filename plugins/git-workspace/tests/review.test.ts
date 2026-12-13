import test from "node:test";
import assert from "node:assert/strict";
import { checkState, mergeBlockReason } from "../src/review.ts";
const request = { state: "open", headSha: "abc", draft: false };
const checks = { page: 1, items: [], hasNext: false, busy: false, error: "" };
test("merge readiness distinguishes unknown, in-progress, failed and completed checks", () => {
  assert.match(mergeBlockReason(request, { ...checks, page: 0 }), /正在读取/);
  assert.match(mergeBlockReason(request, { ...checks, error: "offline" }), /读取失败/);
  assert.match(mergeBlockReason(request, { ...checks, hasNext: true }), /未加载/);
  assert.match(
    mergeBlockReason(request, { ...checks, items: [{ status: "completed" }] }),
    /仍在进行/,
  );
  assert.match(
    mergeBlockReason(request, {
      ...checks,
      items: [{ status: "completed", conclusion: "failure" }],
    }),
    /检查失败/,
  );
  assert.equal(
    mergeBlockReason(request, {
      ...checks,
      items: [{ status: "completed", conclusion: "success" }],
    }),
    "",
  );
  assert.equal(mergeBlockReason(request, checks), "");
  assert.equal(checkState({ status: "success" }), "success");
});
test("drafts, missing HEAD and closed requests cannot be offered a merge", () => {
  assert.match(mergeBlockReason({ ...request, draft: true }, checks), /草稿/);
  assert.match(mergeBlockReason({ ...request, headSha: undefined }, checks), /来源提交/);
  assert.match(mergeBlockReason({ ...request, state: "merged" }, checks), /不能再次/);
});

test("review blockers retain decisions per author and allow approval or dismissal", () => {
  const review = (author, state, day) => ({
    id: author + day,
    author,
    state,
    createdAt: `2026-12-${day}T08:00:00Z`,
  });
  const page = (items) => ({ ...checks, items });
  assert.match(mergeBlockReason(request, checks, { ...checks, page: 0 }), /正在读取评审/);
  assert.match(mergeBlockReason(request, checks, { ...checks, hasNext: true }), /评审未加载/);
  assert.match(mergeBlockReason(request, checks, { ...checks, error: "offline" }), /评审读取失败/);
  const requested = review("alice", "CHANGES_REQUESTED", "10");
  assert.match(
    mergeBlockReason(request, checks, page([requested, review("alice", "COMMENTED", "11")])),
    /要求修改/,
  );
  assert.match(
    mergeBlockReason(request, checks, page([requested, review("bob", "APPROVED", "11")])),
    /要求修改/,
  );
  assert.equal(
    mergeBlockReason(request, checks, page([review("alice", "APPROVED", "11"), requested])),
    "",
  );
  assert.equal(
    mergeBlockReason(request, checks, page([requested, review("alice", "DISMISSED", "11")])),
    "",
  );
});
