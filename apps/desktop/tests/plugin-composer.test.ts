import { expect, it, vi } from "vitest";
import { preparePluginDraft } from "../src/lib/plugin-composer";
import { composerFileHistory } from "@lumo/ui/composer-files";
it("preserves target session and append intent and imports only validated inline attachments", async () => {
  const importer = vi.fn(async (name: string) => ({
    id: "a",
    name,
    path: "/local/a",
    mime: "text/plain",
    size: 3,
  }));
  const result = await preparePluginDraft(
    { text: "设计参考", mode: "append", files: [{ name: "设计.json", data: "e30=" }] },
    "session-a",
    importer,
  );
  expect(result.sessionId).toBe("session-a");
  expect(result.mode).toBe("append");
  expect(result.attachments[0].name).toBe("设计.json");
  expect(importer).toHaveBeenCalledWith("设计.json", "e30=");
});
it("rejects invalid or excessive attachment payloads before importing any file", async () => {
  const importer = vi.fn();
  for (const files of [
    [{ name: "a", data: "not base64!" }],
    Array.from({ length: 9 }, () => ({ name: "a", data: "e30=" })),
    [{ name: "a", data: "a".repeat(24 * 1024 * 1024 + 1) }],
  ])
    await expect(preparePluginDraft({ files }, "s", importer)).rejects.toThrow();
  expect(importer).not.toHaveBeenCalled();
});

it("preserves role and requirement references while deduplicating and bounding untrusted identifiers", async () => {
  const result = await preparePluginDraft(
    {
      text: "请评审",
      mentionIds: ["product", "requirement:req-1", "product", null, 42, "x".repeat(201)],
    },
    "session-a",
    vi.fn(),
  );
  expect(result.mentionIds).toEqual(["product", "requirement:req-1"]);
  const many = await preparePluginDraft(
    { mentionIds: Array.from({ length: 40 }, (_, i) => `role-${i}`) },
    "s",
    vi.fn(),
  );
  expect(many.mentionIds).toHaveLength(30);
  expect((await preparePluginDraft({ mentionIds: "product" }, "s", vi.fn())).mentionIds).toEqual(
    [],
  );
});
it("growing authoring history keeps recent images without blocking the next send", () => {
  const file = (id: string) => ({
    id,
    name: id + ".png",
    data: "aW1hZ2U=",
    mime: "image/png",
    size: 5 * 1024 * 1024,
  });
  const first = { content: "最初参考图", files: [file("first")] };
  expect(composerFileHistory([first], [file("current")])[0].files).toEqual(first.files);
  const recent = {
    content: "最近的图",
    files: Array.from({ length: 8 }, (_, i) => file("recent" + i)),
  };
  const current = Array.from({ length: 4 }, (_, i) => file("current" + i));
  const bounded = composerFileHistory([first, recent], current);
  expect(bounded[0].files).toEqual([]);
  expect(bounded[1].files?.map((file) => file.id)).toEqual([
    "recent2",
    "recent3",
    "recent4",
    "recent5",
    "recent6",
    "recent7",
  ]);
  expect(first.files).toHaveLength(1);
  expect(recent.files).toHaveLength(8);
});
