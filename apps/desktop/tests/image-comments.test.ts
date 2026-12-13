import { expect, it } from "vitest";
import { imageComments, type ImageEdit } from "../src/lib/image-edits";

const first: ImageEdit = {
  kind: "comment",
  number: 1,
  point: { x: 0.4, y: 0.5 },
  text: "原始评论",
};

it("updates the selected comment without adding a pin or changing its position", () => {
  const second: ImageEdit = {
    kind: "comment",
    number: 2,
    point: { x: 0.8, y: 0.2 },
    text: "另一条",
  };
  expect(
    imageComments([first, second, { kind: "comment-update", number: 1, text: "已修改" }]),
  ).toEqual([{ ...first, text: "已修改" }, second]);
  expect(first.text).toBe("原始评论");
});

it("preserves comment content through update/delete undo and redo", () => {
  const edits: ImageEdit[] = [
    first,
    { kind: "comment-update", number: 1, text: "已修改" },
    { kind: "comment-update", number: 1, text: null },
  ];
  expect(imageComments(edits)).toEqual([]);
  expect(imageComments(edits.slice(0, 2))[0].text).toBe("已修改");
  expect(imageComments(edits.slice(0, 1))[0].text).toBe("原始评论");
  expect(imageComments(edits.slice(0, 3))).toEqual([]);
});

it("keeps crop-adjusted positions and does not revive a comment outside the crop", () => {
  const edits: ImageEdit[] = [
    first,
    { kind: "comment", number: 2, point: { x: 0.9, y: 0.9 }, text: "裁切外" },
    { kind: "crop", area: { x: 0.2, y: 0.25, width: 0.4, height: 0.5 } },
    { kind: "comment-update", number: 1, text: "裁切后修改" },
    { kind: "comment-update", number: 2, text: "仍在裁切外" },
  ];
  expect(imageComments(edits)).toEqual([
    { ...first, point: { x: 0.5, y: 0.5 }, text: "裁切后修改" },
  ]);
});
