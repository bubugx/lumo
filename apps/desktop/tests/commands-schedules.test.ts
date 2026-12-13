import { describe, expect, it } from "vitest";
import { nextOccurrence } from "../src/lib/schedules";
import { expandCommand } from "../src/lib/commands";
describe("Local schedule calendar", () => {
  it("skips the weekend while keeping the selected local clock time", () => {
    const friday = new Date(2026, 9, 30, 10, 0).getTime();
    const next = new Date(
      nextOccurrence({ frequency: "weekdays", time: "09:00", intervalMinutes: 60 }, friday),
    );
    expect(next.getDay()).toBe(1);
    expect(next.getDate()).toBe(2);
    expect(next.getHours()).toBe(9);
  });
  it("advances a missed repeating occurrence into the future rather than replaying a backlog", () => {
    const now = new Date(2026, 9, 29, 17, 1).getTime();
    expect(nextOccurrence({ frequency: "interval", time: "", intervalMinutes: 15 }, now)).toBe(
      now + 900000,
    );
    const next = nextOccurrence({ frequency: "daily", time: "09:00", intervalMinutes: 1 }, now);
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
    expect(expandCommand("/inspect $& $1", commands)).toBe("$& $1 / $& / $1 /  / $1x / $&中文");
    expect(expandCommand("/inspect $中文", commands)).toBe("$中文 / $中文 /  /  / $1x / $中文中文");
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
    expect(expandCommand("/review src safe", commands)).toBe("Inspect src with src safe");
    expect(expandCommand("/unknown hi", commands)).toBe("/unknown hi");
  });
});

it("runs on chosen weekdays at the selected local time, including next week", () => {
  const task = {
    frequency: "weekly" as const,
    weekdays: [1, 3],
    time: "09:30",
    intervalMinutes: 60,
  };
  const monday = new Date(2026, 10, 16, 8, 0);
  expect(new Date(nextOccurrence(task, monday.getTime()))).toEqual(new Date(2026, 10, 16, 9, 30));
  expect(new Date(nextOccurrence(task, new Date(2026, 10, 16, 9, 30).getTime()))).toEqual(
    new Date(2026, 10, 18, 9, 30),
  );
  expect(new Date(nextOccurrence(task, new Date(2026, 10, 18, 10, 0).getTime()))).toEqual(
    new Date(2026, 10, 23, 9, 30),
  );
  expect(nextOccurrence({ ...task, weekdays: [] })).toBeNaN();
  expect(nextOccurrence({ ...task, weekdays: [7] })).toBeNaN();
});
it("uses the last day in shorter months and handles leap years and year rollover", () => {
  const task = { frequency: "monthly" as const, monthDay: 31, time: "10:15", intervalMinutes: 60 };
  expect(new Date(nextOccurrence(task, new Date(2026, 0, 31, 11).getTime()))).toEqual(
    new Date(2026, 1, 28, 10, 15),
  );
  expect(new Date(nextOccurrence(task, new Date(2028, 0, 31, 11).getTime()))).toEqual(
    new Date(2028, 1, 29, 10, 15),
  );
  expect(new Date(nextOccurrence(task, new Date(2026, 11, 31, 11).getTime()))).toEqual(
    new Date(2027, 0, 31, 10, 15),
  );
  expect(nextOccurrence({ ...task, monthDay: 0 })).toBeNaN();
  expect(nextOccurrence({ ...task, monthDay: 32 })).toBeNaN();
});
