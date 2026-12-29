import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { agentLogoFile } from "@lumo/protocol/agent-brand";

it("provides vector desktop and bitmap mobile assets for Pi Roam", () => {
  for (const format of ["svg", "png"] as const) {
    const file = agentLogoFile("pi-roam", format);
    expect(file).toBe(`pi-roam.${format}`);
    expect(existsSync(resolve(process.cwd(), "public/agent-logos", file!))).toBe(true);
  }
  expect(agentLogoFile("pi", "svg")).toBe("pi.png");
});
