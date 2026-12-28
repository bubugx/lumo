import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { agentLogoFile } from "@lumo/protocol/agent-brand";

it("keeps the Kimi Code logo mapping backed by a public asset", () => {
  const logo = agentLogoFile("kimi-code");
  expect(logo).toBe("kimi-code.png");
  expect(existsSync(resolve(process.cwd(), "public/agent-logos", logo!))).toBe(true);
});
