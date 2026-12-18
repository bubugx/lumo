import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  scheduleExclusionEnd,
  scheduleExclusionsError,
  scheduleExclusionText,
  type ScheduleExclusion,
} from "@lumo/protocol/schedule-exclusions";
import { nextOccurrence } from "../src/lib/schedules";

const at = (value: string) => new Date(value).getTime();
const calendar = { frequency: "daily" as const, time: "09:00", intervalMinutes: 15 };
describe("schedule exclusion validation", () => {
  it("accepts legacy plans and validates each rule at the shared trust boundary", () => {
    expect(scheduleExclusionsError(undefined)).toBe("");
    expect(scheduleExclusionsError([])).toBe("");
    for (const invalid of [
      null,
      {},
      new Array(21).fill({ kind: "once", at: "2026-12-18T09:00" }),
      [null],
      [{ kind: "other" }],
      [{ kind: "daily", start: "25:00", end: "08:00" }],
      [{ kind: "weekly", weekdays: [], start: "00:00", end: "00:00" }],
      [{ kind: "weekly", weekdays: [7], start: "00:00", end: "00:00" }],
      [{ kind: "range", start: "2026-02-30T09:00", end: "2026-03-03T09:00" }],
      [{ kind: "range", start: "2026-12-18T10:00", end: "2026-12-18T09:00" }],
      [{ kind: "once", at: "2026-12-18T09:00Z" }],
      [{ kind: "once", at: "2026-12-18T09:00", ignored: true }],
    ])
      expect(scheduleExclusionsError(invalid)).not.toBe("");
  });
  it("describes overnight, all-day and exact-minute rules", () => {
    expect(scheduleExclusionText({ kind: "daily", start: "22:00", end: "08:00" })).toContain(
      "次日 08:00",
    );
    expect(
      scheduleExclusionText({ kind: "weekly", weekdays: [6, 0], start: "00:00", end: "00:00" }),
    ).toBe("每周 六、日 · 全天");
    expect(scheduleExclusionText({ kind: "once", at: "2026-12-18T09:00" })).toContain(
      "跳过这一分钟",
    );
  });
});

describe("schedule exclusion calendar", () => {
  it("handles both occurrences of a repeated DST hour and rejects nonexistent local times", () => {
    const moduleUrl = new URL("../../../packages/protocol/schedule-exclusions.ts", import.meta.url);
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `
      import assert from 'node:assert/strict';
      import {scheduleExclusionEnd, scheduleExclusionsError} from ${JSON.stringify(moduleUrl.href)};
      const rules=[{kind:'daily',start:'00:30',end:'01:30'}];
      for (const offset of ['-04:00','-05:00']) {
        const at=new Date('2026-11-01T01:15:00'+offset).getTime();
        assert.equal(scheduleExclusionEnd(rules,at),new Date('2026-11-01T01:30:00'+offset).getTime());
      }
      assert.notEqual(scheduleExclusionsError([{kind:'once',at:'2026-03-08T02:30'}]),'');
      assert.equal(scheduleExclusionEnd([{kind:'daily',start:'22:00',end:'03:30'}],new Date('2026-03-08T03:10:00-04:00').getTime()),new Date('2026-03-08T03:30:00-04:00').getTime());
    `,
      ],
      { env: { ...process.env, TZ: "America/New_York" }, stdio: "pipe" },
    );
  });
  it("includes the start, excludes the end and uses the start day for overnight weekly windows", () => {
    const rules: ScheduleExclusion[] = [
      { kind: "weekly", weekdays: [5], start: "22:00", end: "08:00" },
    ];
    for (const time of ["2026-12-18T22:00", "2026-12-19T00:00", "2026-12-19T07:59"])
      expect(scheduleExclusionEnd(rules, at(time))).toBe(at("2026-12-19T08:00"));
    for (const time of [
      "2026-12-18T07:59",
      "2026-12-18T21:59",
      "2026-12-19T08:00",
      "2026-12-19T22:00",
    ])
      expect(scheduleExclusionEnd(rules, at(time))).toBeUndefined();
  });
  it("skips weekends and resumes at the next calendar occurrence", () => {
    expect(
      nextOccurrence(
        {
          ...calendar,
          exclusions: [{ kind: "weekly", weekdays: [6, 0], start: "00:00", end: "00:00" }],
        },
        at("2026-12-18T10:00"),
      ),
    ).toBe(at("2026-12-21T09:00"));
  });
  it("preserves the interval grid while jumping over overnight and overlapping rules", () => {
    const rules: ScheduleExclusion[] = [
      { kind: "daily", start: "22:00", end: "08:00" },
      { kind: "daily", start: "07:30", end: "08:30" },
      { kind: "once", at: "2026-12-19T08:31" },
    ];
    expect(
      nextOccurrence(
        { ...calendar, frequency: "interval", exclusions: rules },
        at("2026-12-18T21:46"),
      ),
    ).toBe(at("2026-12-19T08:46"));
  });
  it("skips a precise minute without excluding the following minute", () => {
    const exclusions: ScheduleExclusion[] = [{ kind: "once", at: "2026-12-18T09:00" }];
    expect(nextOccurrence({ ...calendar, exclusions }, at("2026-12-18T08:00"))).toBe(
      at("2026-12-19T09:00"),
    );
    expect(scheduleExclusionEnd(exclusions, at("2026-12-18T09:00") + 59999)).toBe(
      at("2026-12-18T09:01"),
    );
    expect(scheduleExclusionEnd(exclusions, at("2026-12-18T09:01"))).toBeUndefined();
  });
  it("jumps over long dated ranges without walking through each interval", () => {
    const exclusions: ScheduleExclusion[] = [
      { kind: "range", start: "2026-12-18T00:00", end: "2056-12-18T09:00" },
    ];
    expect(
      nextOccurrence(
        { ...calendar, frequency: "interval", intervalMinutes: 1, exclusions },
        at("2026-12-18T08:00"),
      ),
    ).toBe(at("2056-12-18T09:00"));
    expect(scheduleExclusionEnd(exclusions, at("2056-12-18T09:00"))).toBeUndefined();
  });
  it("keeps monthly leap-day behavior when a dated exception blocks February", () => {
    expect(
      nextOccurrence(
        {
          ...calendar,
          frequency: "monthly",
          monthDay: 31,
          exclusions: [{ kind: "range", start: "2028-02-29T00:00", end: "2028-03-01T00:00" }],
        },
        at("2028-01-31T10:00"),
      ),
    ).toBe(at("2028-03-31T09:00"));
  });
  it("returns no time for an excluded one-off or a completely blocked recurring plan", () => {
    const exclusions: ScheduleExclusion[] = [{ kind: "daily", start: "00:00", end: "00:00" }];
    expect(nextOccurrence({ ...calendar, exclusions }, at("2026-12-18T08:00"))).toBeNaN();
    expect(
      nextOccurrence({ ...calendar, frequency: "once", time: "2026-12-18T09:00", exclusions }),
    ).toBeNaN();
    expect(nextOccurrence({ ...calendar, exclusions: [{ kind: "bad" } as any] })).toBeNaN();
  });
});
