import { expect, test } from "vitest";
import { skillCatalog } from "../src/lib/skill-catalog";

test("omits an empty catalog and keeps a single package's exact path", () => {
  expect(skillCatalog([])).toBe("");
  const skill = { name: "检查", path: "/资料/检查/SKILL.md" };
  expect(skillCatalog([skill, skill])).toBe(
    '## 可用 Skills\n根据任务需要读取 SKILL.md 及包内依赖。\n- "检查" → "/资料/检查/SKILL.md"',
  );
});

test("shares exact roots, preserves aliases and same-name packages, and sorts by UTF-16", () => {
  const skills = [
    { name: "\ue000", path: "/资料/\ue000/SKILL.md" },
    { name: "📝", path: "/资料/📝/SKILL.md" },
    { name: "检查", path: "/资料/检查/SKILL.md" },
    { name: "检查", path: "/项目/检查/SKILL.md" },
    { name: "检查", path: "/资料/custom/SKILL.md" },
    { name: "别名", path: "/资料/custom/SKILL.md" },
  ];
  const result = skillCatalog(skills);
  expect(skillCatalog([...skills, ...skills].reverse())).toBe(result);
  expect(result.split("\n").slice(2)).toEqual([
    '- "/资料/<名称>/SKILL.md" 名称列表 ["检查","📝","\ue000"]',
    '- "别名" → "/资料/custom/SKILL.md"',
    '- "检查" → "/资料/custom/SKILL.md"',
    '- "检查" → "/项目/检查/SKILL.md"',
  ]);
});

test("preserves Windows separators and quotes names that contain delimiters", () => {
  const result = skillCatalog([
    { name: "一,二", path: "C:\\My Skills\\一,二\\SKILL.md" },
    { name: "test", path: "C:\\My Skills\\test\\SKILL.md" },
    { name: 'a"\nb', path: "D:\\Other\\name\\SKILL.md" },
  ]);
  expect(result.split("\n").slice(2)).toEqual([
    '- "C:\\\\My Skills\\\\<名称>\\\\SKILL.md" 名称列表 ["test","一,二"]',
    '- "a\\"\\nb" → "D:\\\\Other\\\\name\\\\SKILL.md"',
  ]);
});
