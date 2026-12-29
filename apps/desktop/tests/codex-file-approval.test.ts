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
  for (const title of [input.approvalMethod, "Review", "apply_patch (2/3)"]) {
    expect(approvalDetails(title, input)).toEqual({
      title: "修改文件",
      description: fileChangePreview + "\nReview\ndocs",
      command: "",
    });
  }
});

it("preserves missing-file fallbacks and ignores file previews for command approvals", () => {
  expect(approvalDetails("item/fileChange/requestApproval", { grantRoot: "docs" })).toEqual({
    title: "修改文件",
    description: "docs",
    command: "",
  });
  expect(
    approvalDetails("", {
      approvalMethod: "item/commandExecution/requestApproval",
      command: "echo ok",
      fileChangePreview: "unrelated",
    }),
  ).toEqual({ title: "执行命令", description: "", command: "echo ok" });
});
