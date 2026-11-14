import { describe, expect, it } from "vitest";
import { nextOccurrence } from "../src/lib/schedules";
import { expandCommand } from "../src/lib/commands";
describe("Local schedule calendar", () => {
  it("skips the weekend while keeping the selected local clock time", () => {
    const friday = new Date(2026, 9, 30, 10, 0).getTime();
    const next = new Date(
      nextOccurrence(
        { frequency: "weekdays", time: "09:00", intervalMinutes: 60 },
        friday,
      ),
    );
    expect(next.getDay()).toBe(1);
    expect(next.getDate()).toBe(2);
    expect(next.getHours()).toBe(9);
  });
  it("advances a missed repeating occurrence into the future rather than replaying a backlog", () => {
    const now = new Date(2026, 9, 29, 17, 1).getTime();
    expect(
      nextOccurrence(
        { frequency: "interval", time: "", intervalMinutes: 15 },
        now,
      ),
    ).toBe(now + 900000);
    const next = nextOccurrence(
      { frequency: "daily", time: "09:00", intervalMinutes: 1 },
      now,
    );
    expect(new Date(next).getDate()).toBe(30);
  });
  it("rejects an invalid clock time", () => {
    expect(
      Number.isNaN(
        nextOccurrence({
          frequency: "daily",
          time: "99:99",
          intervalMinutes: 1,
        }),
      ),
    ).toBe(true);
  });
});
describe("Project slash command expansion", () => {
  it("keeps dollar tokens in user arguments literal and expands only the original template", () => {
    const commands = [
      {
        id: "inspect",
        name: "inspect",
        description: "检查",
        prompt: "$ARGUMENTS / $1 / $2 / $9 / $1x / $1中文",
      },
    ];
    expect(expandCommand("/inspect $& $1", commands)).toBe(
      "$& $1 / $& / $1 /  / $1x / $&中文",
    );
    expect(expandCommand("/inspect $中文", commands)).toBe(
      "$中文 / $中文 /  /  / $1x / $中文中文",
    );
    expect(expandCommand("/inspect $ARGUMENTS", commands)).toBe(
      "$ARGUMENTS / $ARGUMENTS /  /  / $1x / $ARGUMENTS中文",
    );
  });
  it("expands project commands and arguments without shell evaluation", () => {
    const commands = [
      {
        id: "command:review",
        name: "review",
        description: "review",
        prompt: "---\ndescription: test\n---\nInspect $1 with $ARGUMENTS",
      },
    ];
    expect(expandCommand("/review src safe", commands)).toBe(
      "Inspect src with src safe",
    );
    expect(expandCommand("/unknown hi", commands)).toBe("/unknown hi");
  });
});
