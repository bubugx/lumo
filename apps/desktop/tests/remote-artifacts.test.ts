import { beforeEach, expect, test, vi } from "vitest";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ call: mock.call }));
import { RemoteArtifacts, sessionArtifactPath } from "../src/lib/remote-artifacts";
import type { Session } from "../src/lib/types";
const session = {
  id: "s",
  messages: [
    {
      id: "m",
      role: "assistant",
      blocks: [{ type: "text", text: "[交付](report.csv)" }],
      fileChanges: [
        { path: "src/app.ts", status: "M" },
        { path: "deleted.txt", status: "D" },
      ],
    },
  ],
} as Session;
beforeEach(() => mock.call.mockReset());
test("authorizes message files, chunks transfers, reuses bounded cache and clears on disconnect", async () => {
  const artifacts = new RemoteArtifacts(),
    data = Buffer.alloc(220000, "x").toString("base64");
  mock.call.mockResolvedValue({ data, bytes: 220000 });
  const first = await artifacts.page(session, "/workspace", "m", "report.csv", 0);
  expect(first.data.length).toBe(196608);
  expect(first.nextOffset).toBe(196608);
  const second = await artifacts.page(session, "/workspace", "m", "report.csv", first.nextOffset!);
  expect(first.data + second.data).toBe(data);
  expect(second.nextOffset).toBe(null);
  expect(mock.call).toHaveBeenCalledOnce();
  await artifacts.page(session, "/workspace", "m", "src/app.ts", 0);
  expect(mock.call).toHaveBeenCalledTimes(2);
  artifacts.reset();
  await artifacts.page(session, "/workspace", "m", "report.csv", 0);
  expect(mock.call).toHaveBeenCalledTimes(3);
});
test("rejects forged paths, deleted files, other conversations and invalid offsets before native read", async () => {
  const artifacts = new RemoteArtifacts();
  for (const [id, path, offset] of [
    ["m", "../secrets.env", 0],
    ["unknown", "report.csv", 0],
    ["m", "deleted.txt", 0],
    ["m", "report.csv", -1],
    ["m", "report.csv", 0.5],
  ] as const)
    await expect(artifacts.page(session, "/workspace", id, path, offset)).rejects.toThrow();
  expect(mock.call).not.toHaveBeenCalled();
  await expect(
    artifacts.page({ ...session, messages: [] }, "/workspace", "m", "report.csv", 0),
  ).rejects.toThrow();
});
test("failed native reads are retryable rather than poisoning the cache", async () => {
  const artifacts = new RemoteArtifacts();
  mock.call
    .mockRejectedValueOnce(Error("file unavailable"))
    .mockResolvedValue({ data: "eA==", bytes: 1 });
  await expect(artifacts.page(session, "/workspace", "m", "report.csv", 0)).rejects.toThrow(
    "file unavailable",
  );
  expect((await artifacts.page(session, "/workspace", "m", "report.csv", 0)).data).toBe("eA==");
});

test("opens outside deliveries using the path recorded in the assistant message", async () => {
  const artifacts = new RemoteArtifacts();
  const cwd = "/workspace";
  const delivered = "../exports/report.csv";
  const requested = "/workspace/../exports/report.csv";
  const owner = {
    ...session,
    messages: [
      { ...session.messages[0], blocks: [{ type: "text", text: `[交付](${delivered})` }] },
    ],
  } as Session;
  const page = { data: "a,b", bytes: 3, nextOffset: null };
  mock.call.mockRejectedValueOnce("路径超出了已选择的工作区").mockResolvedValueOnce(page);

  await expect(artifacts.page(owner, cwd, "m", requested, 0, "text")).resolves.toEqual(page);
  expect(mock.call).toHaveBeenNthCalledWith(1, "read_preview_page", {
    cwd,
    path: requested,
    workspaceOnly: true,
    offset: 0,
    text: true,
  });
  expect(mock.call).toHaveBeenNthCalledWith(2, "read_preview_page", {
    cwd,
    path: delivered,
    workspaceOnly: false,
    linkedArtifact: true,
    offset: 0,
    text: true,
  });
});

test("matches delivered Windows file URLs against drive-absolute preview paths", async () => {
  const owner = {
    ...session,
    messages: [
      {
        ...session.messages[0],
        blocks: [{ type: "text", text: "[交付](file:///C:/exports/Final%20Report.pdf)" }],
      },
    ],
  } as Session;

  await expect(
    sessionArtifactPath(owner, "C:/workspace", "m", "c:\\exports\\Final Report.pdf"),
  ).resolves.toBe("C:/exports/Final Report.pdf");
});

test("retries an archived delivery link after a transient transcript read failure", async () => {
  const owner = {
    ...session,
    messages: [
      {
        ...session.messages[0],
        blocks: [{ type: "text", text: "(truncated)", textSource: "archived-text" }],
      },
    ],
  } as Session;
  mock.call
    .mockRejectedValueOnce(Error("transcript temporarily unavailable"))
    .mockResolvedValueOnce("[交付](/exports/report.pdf)");

  const locate = () => sessionArtifactPath(owner, "/workspace", "m", "/exports/report.pdf");
  await expect(locate()).resolves.toBeUndefined();
  await expect(locate()).resolves.toBe("/exports/report.pdf");
  await expect(locate()).resolves.toBe("/exports/report.pdf");
  expect(mock.call).toHaveBeenCalledTimes(2);
});
