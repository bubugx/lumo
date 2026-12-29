import { expect, it } from "vitest";
import { approvalDetails } from "@lumo/protocol/approval-details";

it("shows Codex file targets on both approval cards and remote previews without hiding scope", () => {
  const fileChangePreview = "apply_patch (2/3)\n+ docs/资料.txt\n- old.txt";
  const input = {
    approvalMethod: "item/fileChange/requestApproval",
    fileChangePreview,
    grantRoot: "docs",
    reason: "Review",
  };
  for (const title of [input.approvalMethod, "Review", "apply_patch"]) {
    expect(approvalDetails(title, input, true)).toEqual({
      title: "修改文件",
      description: fileChangePreview + "\nReview\ndocs",
      command: "",
    });
  }
});

it("keeps file paths, reasons and the write scope independent even without a preview", () => {
  const approvalMethod = "item/fileChange/requestApproval";
  for (const [params, description] of [
    [{ path: "a", file_path: "b", grantRoot: "docs" }, "a\nb\ndocs"],
    [{ reason: "Review", grantRoot: "docs" }, "Review\ndocs"],
    [{ path: "docs", grantRoot: "docs" }, "docs"],
    [{ fileChangePreview: "+ docs/test", grantRoot: null }, "+ docs/test"],
    [{ reason: "Review" }, "Review"],
    [{ reason: null, grantRoot: null }, ""],
  ] as const) {
    const input = { approvalMethod, ...params };
    expect(approvalDetails("apply_patch", input, true).description).toBe(description);
    expect(approvalDetails("apply_patch", input).description).toBe(description);
  }
});

it("keeps the scope visible and requires local review of oversized Codex file requests", () => {
  const input = {
    approvalMethod: "item/fileChange/requestApproval",
    fileChangePreview: "+ docs/test",
    grantRoot: "docs",
    reason: "😀".repeat(1600),
  };
  const remote = approvalDetails("", input, true);
  expect(remote.localOnly).toBe(true);
  expect(remote.description.startsWith("docs\n+ docs/test\n")).toBe(true);
  expect(remote.description.length).toBeLessThanOrEqual(3000);
  expect(remote.description).not.toMatch(/[\uD800-\uDBFF]…$/);
  expect(approvalDetails("", input).description).toContain(input.reason);
  expect(
    approvalDetails("", { ...input, reason: "", other: "x".repeat(25000) }, true).localOnly,
  ).toBe(true);
});

it("preserves missing-file fallbacks and ignores file previews for command approvals", () => {
  expect(approvalDetails("item/fileChange/requestApproval", { grantRoot: "docs" })).toEqual({
    title: "修改文件",
    description: "docs",
    command: "",
  });
  expect(
    approvalDetails(
      "",
      {
        approvalMethod: "item/commandExecution/requestApproval",
        command: "echo ok",
        fileChangePreview: "unrelated",
        other: "x".repeat(25000),
      },
      true,
    ),
  ).toEqual({ title: "执行命令", description: "", command: "echo ok" });
});
