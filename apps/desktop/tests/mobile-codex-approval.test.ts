import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { approvalDetails } from "@lumo/protocol/approval-details";
import { ApprovalRemote } from "../../mobile/ApprovalRemote";
import hostCard from "../src-tauri/tests/fixtures/codex-mobile-approval.json";

vi.mock("react-native", () => ({
  View: "div",
  Text: ({ children }: { children: string }) => createElement("span", null, children),
}));
vi.mock("../../mobile/MobileControls", () => ({
  Glass: "section",
  Action: ({ title }: { title: string }) => createElement("button", null, title),
}));
vi.mock("../../mobile/MobileFormControls", () => ({ FieldInput: "input" }));
vi.mock("../../mobile/mobile-copy", () => ({ localize: (zh: string) => zh }));
vi.mock("../../mobile/mobile-theme", () => ({ useMobileTheme: () => ({ colors: {} }) }));
vi.mock("../../mobile/mobile-styles", () => ({ useMobileStyles: () => ({}) }));
vi.mock("../../mobile/connection", () => ({ connection: { state: { activeDeviceId: "test" } } }));
vi.mock("../../mobile/session-sync", () => ({ approvalResponseIssue: vi.fn() }));

function renderCard(approval: ComponentProps<typeof ApprovalRemote>["approval"]) {
  return renderToStaticMarkup(
    createElement(ApprovalRemote, { sessionId: "s", messageId: "m", connected: true, approval }),
  );
}

it("renders the same file, reason and grant root on direct Host and relayed cards", () => {
  // A direct card must be readable without inspecting the provider's raw input.
  const { title, description, question } = hostCard;
  const relay = approvalDetails(hostCard.title, hostCard.input, true);
  for (const approval of [{ title, description, question }, relay]) {
    const html = renderCard(approval);
    expect(html).toContain("apply_patch (1/1)\n+ docs/资料.txt\nUpdate the guide\ndocs");
    expect(html).toContain(">允许<");
  }
});

it("does not offer remote acceptance of a clipped file approval", () => {
  const input = { ...hostCard.input, reason: "x".repeat(3100) };
  const html = renderCard(approvalDetails(hostCard.title, input, true));
  expect(html).toContain("docs\napply_patch");
  expect(html).toContain(">拒绝<");
  expect(html).not.toContain(">允许<");
});
