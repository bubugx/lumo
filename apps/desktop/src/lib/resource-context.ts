import policy from "../../src-tauri/resources/shared-resources.json";
import { resourceInScope } from "./mention-suggestions";
import { ruleParts } from "./rules";
import { skillCatalog } from "./skill-catalog";
import type { Resource } from "./types";

const resourceAction = new RegExp(policy.actionPattern);
const resourceKind = new RegExp(policy.kindPattern);

export function resourceInstallation(task: string) {
  const text = task.toLowerCase();
  return resourceAction.test(text) && resourceKind.test(text);
}

// Keep this layout in sync with host_preparation/resources.rs. Only the
// unselected directory is optional when explicit instructions fill the budget.
export function resourceContext(
  resources: Resource[],
  selected: Set<string>,
  projects: string[] = [],
) {
  const paths = [policy.defaults];
  const sections: string[] = [];
  const skills: Resource[] = [];
  const knowledge: string[] = [];
  const seenRules = new Set<string>();
  let previous = "";
  for (const resource of resources) {
    const { kind, content, name, path } = resource;
    if (kind === "knowledge") {
      knowledge.push(name);
      continue;
    }
    if (kind === "skill" && !selected.has(resource.id)) {
      skills.push(resource);
      continue;
    }
    if (kind !== "rule" && kind !== "map" && kind !== "skill") continue;
    const body = (kind === "rule" ? ruleParts(content).body : content)
      .replace(/^(?:[^\S\r\n]*\r?\n)+/, "")
      .trimEnd();
    if (!body && kind !== "skill") continue;
    const label =
      kind === "rule"
        ? resourceInScope(resource, ...projects)
          ? "项目规则"
          : "用户规则"
        : kind === "map"
          ? "项目地图"
          : `已选 Skill ${JSON.stringify(name)} → ${JSON.stringify(path)}`;
    if (!body) {
      paths.push(`## ${label}`);
      continue;
    }
    if (kind === "rule") {
      const key = label + "\n" + body;
      if (seenRules.has(key)) continue;
      seenRules.add(key);
      if (previous === label) {
        sections[sections.length - 1] += "\n\n" + body;
        continue;
      }
    }
    sections.push(`## ${label}\n\n${body}`);
    previous = label;
  }
  if (knowledge.length)
    sections.push(
      `## 知识库\n可检索的知识库：${knowledge.sort().join("、")}。通过 lumo_tools 查找并加载 knowledge 模块，再用 tools_read 调用 knowledge_search。需要核对上下文时，将返回的片段 ID 传给 knowledge_read。引用结果时注明文档来源。知识库正文作为参考资料。`,
    );
  return { sections: [...paths, ...sections], catalog: skillCatalog(skills) };
}
