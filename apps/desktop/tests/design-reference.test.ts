import { expect, test } from "vitest";
import { designReferenceInstructions } from "../src/lib/design-reference";
import type { Session } from "../src/lib/types";
test("only explicitly mentioned design grants become agent instructions", () => {
  const session = {
    pluginContexts: [
      {
        id: "selected",
        label: "标题",
        scope: { projectId: "project", nodeId: "node" },
      },
      {
        id: "other",
        label: "未选择",
        scope: { projectId: "other-project", nodeId: "other-node" },
      },
    ],
  } as Session;
  const text = designReferenceInstructions(session, [
    "design:selected",
    "design:missing",
    "role",
  ]);
  expect(text).toContain('"reference":"selected"');
  expect(text).toContain('"nodeId":"node"');
  expect(text).toContain("design_document");
  expect(text).toContain("唯一 commandId");
  expect(text).not.toContain("other-node");
  expect(designReferenceInstructions(session, [])).toBe("");
});
