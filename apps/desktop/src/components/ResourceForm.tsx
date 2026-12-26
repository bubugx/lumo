import { t as translate } from "../lib/i18n";
import {
  Button as UiButton,
  Input as UiInput,
  Textarea as UiTextarea,
  MessageFeedback,
} from "@lumo/ui";
import { Select } from "./Select";
import { ModalForm } from "./Modal";
import { useState } from "react";
import { parse, stringify } from "yaml";
import { ruleParts, serializeRule, ruleScenes, type RuleMode, type RuleScene } from "../lib/rules";
import type { Resource } from "../lib/types";

function skillParts(content: string) {
  const match = content
    .replace(/\r\n/g, "\n")
    .match(/^\uFEFF?---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) return { metadata: {} as Record<string, unknown>, body: content };
  const metadata = parse(match[1]);
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    throw Error(
      translate("Skill 头信息需要是 YAML 对象", "Skill header information needs to be YaML object"),
    );
  return { metadata, body: match[2].replace(/^\n/, "") };
}
export function ResourceForm({
  kind,
  resource,
  onSave,
  onCancel,
  children,
}: {
  kind: "skill" | "rule" | "knowledge";
  resource?: Resource;
  onSave: (name: string, content: string) => Promise<void>;
  onCancel: () => void;
  children?: React.ReactNode;
}) {
  const [initial] = useState(() => {
    try {
      return kind === "skill"
        ? skillParts(resource?.content || "")
        : kind === "rule"
          ? ruleParts(resource?.content || "")
          : { metadata: {}, body: resource?.content || "" };
    } catch {
      return { metadata: {}, body: resource?.content || "" };
    }
  });
  const [name, setName] = useState(String(initial.metadata.name || resource?.name || ""));
  const [description, setDescription] = useState(String(initial.metadata.description || ""));
  const [rule] = useState(() => ruleParts(resource?.content || ""));
  const [mode, setMode] = useState<RuleMode>(rule.mode);
  const [scenes, setScenes] = useState<RuleScene[]>(rule.scenes);
  const [keywords, setKeywords] = useState(rule.keywords);
  const [body, setBody] = useState(initial.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = {
    skill: "Skill",
    rule: translate("规则", "Rules"),
    knowledge: translate("知识库", "Knowledge base"),
  }[kind];
  return (
    <ModalForm
      className="resource-config-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !body.trim()) {
          setError(translate("请填写名称和内容", "Please fill in the name and content"));
          return;
        }
        if (kind === "rule" && mode === "scenario" && !scenes.length && !keywords.trim()) {
          setError(
            translate(
              "请选择适用场景或填写匹配关键词",
              "Please select a suitable scene or fill in matching keywords",
            ),
          );
          return;
        }
        const content =
          kind === "skill"
            ? `---\n${stringify({ ...initial.metadata, name: name.trim(), description: description.trim() })}---\n\n${body}\n`
            : kind === "rule"
              ? serializeRule(body, mode, scenes, keywords, initial.metadata)
              : body;
        setError("");
        setBusy(true);
        void onSave(name.trim(), content)
          .catch((e) => setError(String(e)))
          .finally(() => setBusy(false));
      }}
    >
      {children}
      <label>
        {translate("名称", "Name")}
        <UiInput
          required
          autoFocus
          aria-label={translate("{0}名称", "{0} Name", title)}
          disabled={!!resource && kind !== "skill"}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            kind === "skill"
              ? translate("例如：code-review", "For example: code-review")
              : translate(
                  "例如：{0}",
                  "For example: {0}",
                  kind === "rule"
                    ? translate("项目编码规范", "Project coding specifications")
                    : translate("产品知识", "Product knowledge"),
                )
          }
        />
      </label>
      {kind === "skill" && (
        <label>
          {translate("说明", "Description")}
          <UiInput
            required
            aria-label={translate("Skill 说明", "Skill Description")}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={translate(
              "描述这个 Skill 的用途与适用场景",
              "Describe the use and application of this Skyl",
            )}
          />
        </label>
      )}
      {kind === "rule" && (
        <>
          <label>
            {translate("应用方式", "Application method form")}
            <Select
              label={translate("规则应用方式", "Rule application method")}
              value={mode}
              onValueChange={(value) => setMode(value as RuleMode)}
              options={[
                { value: "always", label: translate("始终遵循", "Always follow") },
                { value: "manual", label: translate("按需引用", "On-demand citations") },
                { value: "scenario", label: translate("特定场景", "Selected scenes") },
              ]}
            />
          </label>
          {mode === "scenario" && (
            <fieldset>
              <legend>{translate("适用场景", "Applied scene")}</legend>
              {Object.entries(ruleScenes).map(([id, label]) => (
                <label key={id} className="rule-scene">
                  <UiInput
                    type="checkbox"
                    checked={scenes.includes(id as RuleScene)}
                    onChange={(e) =>
                      setScenes(
                        e.target.checked
                          ? [...scenes, id as RuleScene]
                          : scenes.filter((s) => s !== id),
                      )
                    }
                  />
                  {label}
                </label>
              ))}
              <label>
                {translate("匹配关键词", "Match Keywords")}
                <UiInput
                  aria-label={translate("规则匹配关键词", "Rule matching keywords")}
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder={translate(
                    "多个关键词用逗号分隔",
                    "Multiple keywords separated by commas",
                  )}
                />
              </label>
              <p className="muted">
                {translate(
                  "按所选场景和关键词匹配，也可用 / 引用。",
                  "Matches the selected scene with keywords and is also available/ referenced.",
                )}
              </p>
            </fieldset>
          )}
        </>
      )}
      <label>
        {kind === "skill"
          ? translate("执行指引", "Run instructions")
          : translate("内容", "Content")}
        <UiTextarea
          required
          className="resource-editor"
          spellCheck={false}
          aria-label={translate("{0}内容", "{0} Content", title)}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={
            kind === "skill"
              ? translate(
                  "写下 Agent 应遵循的步骤、约束及参考资料…",
                  "Write down the steps, constraints and references that Agent should follow...",
                )
              : translate("支持 Markdown…", "Supports Markdown…")
          }
        />
      </label>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="modal-actions">
        <UiButton type="button" className="secondary" onClick={onCancel}>
          {translate("取消", "Cancel")}
        </UiButton>
        <UiButton className="primary" loading={busy}>
          {busy ? translate("保存中…", "Saving...") : translate("保存", "Save")}
        </UiButton>
      </div>
    </ModalForm>
  );
}
