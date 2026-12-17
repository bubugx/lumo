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
    throw Error("Skill 头信息需要是 YAML 对象");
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
  const title = { skill: "Skill", rule: "规则", knowledge: "知识库" }[kind];
  return (
    <ModalForm
      className="resource-config-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim() || !body.trim()) {
          setError("请填写名称和内容");
          return;
        }
        if (kind === "rule" && mode === "scenario" && !scenes.length && !keywords.trim()) {
          setError("请选择适用场景或填写匹配关键词");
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
        名称
        <UiInput
          required
          autoFocus
          aria-label={`${title}名称`}
          disabled={!!resource && kind !== "skill"}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            kind === "skill"
              ? "例如：code-review"
              : `例如：${kind === "rule" ? "项目编码规范" : "产品知识"}`
          }
        />
      </label>
      {kind === "skill" && (
        <label>
          说明
          <UiInput
            required
            aria-label="Skill 说明"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="描述这个 Skill 的用途与适用场景"
          />
        </label>
      )}
      {kind === "rule" && (
        <>
          <label>
            应用方式
            <Select
              label="规则应用方式"
              value={mode}
              onValueChange={(value) => setMode(value as RuleMode)}
              options={[
                { value: "always", label: "始终遵循" },
                { value: "manual", label: "按需引用" },
                { value: "scenario", label: "特定场景" },
              ]}
            />
          </label>
          {mode === "scenario" && (
            <fieldset>
              <legend>适用场景</legend>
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
                匹配关键词
                <UiInput
                  aria-label="规则匹配关键词"
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder="多个关键词用逗号分隔"
                />
              </label>
              <p className="muted">按所选场景和关键词匹配，也可用 / 引用。</p>
            </fieldset>
          )}
        </>
      )}
      <label>
        {kind === "skill" ? "执行指引" : "内容"}
        <UiTextarea
          required
          className="resource-editor"
          spellCheck={false}
          aria-label={`${title}内容`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={
            kind === "skill" ? "写下 Agent 应遵循的步骤、约束及参考资料…" : "支持 Markdown…"
          }
        />
      </label>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="modal-actions">
        <UiButton type="button" className="secondary" onClick={onCancel}>
          取消
        </UiButton>
        <UiButton className="primary" loading={busy}>
          {busy ? "保存中…" : "保存"}
        </UiButton>
      </div>
    </ModalForm>
  );
}
