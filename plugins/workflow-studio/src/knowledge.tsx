import { useId, useRef, useState } from "react";
import { Button, Checkbox, Input, MessageFeedback, Textarea } from "@lumo/ui";
import { invoke } from "@lumo/plugin-sdk";
import { BookOpen, Plus } from "lucide-react";

export function WorkflowKnowledge({ resources, selected, onChange, onImport }: any) {
  const knowledge = resources.filter((item) => item.kind === "knowledge");
  const missing = selected.filter((id) => !knowledge.some((item) => item.id === id));
  const dialog = useRef<any>(null);

  function toggle(id, checked) {
    onChange(checked ? [...selected, id] : selected.filter((value) => value !== id));
  }

  return (
    <section className="knowledge-section" aria-label="共享知识库">
      <div className="knowledge-heading">
        <h3>
          <BookOpen size={15} aria-hidden="true" />
          共享知识库
        </h3>
        <Button type="button" className="secondary" onClick={() => dialog.current.showModal()}>
          <Plus size={14} aria-hidden="true" />
          导入知识
        </Button>
      </div>
      <p className="help">
        {knowledge.length
          ? "勾选后，整个工作流都可使用这些资料。"
          : "导入文档或粘贴文本，供整个工作流使用。"}
      </p>
      {(knowledge.length > 0 || missing.length > 0) && (
        <div className="knowledge-list" role="group" aria-label="可绑定的知识库">
          {knowledge.map((item) => (
            <label className="knowledge-choice" key={item.id}>
              <Checkbox
                checked={selected.includes(item.id)}
                onChange={(event) => toggle(item.id, event.target.checked)}
              />
              <span>{item.name}</span>
            </label>
          ))}
          {missing.map((id) => (
            <label className="knowledge-choice unavailable" key={id}>
              <Checkbox checked onChange={() => toggle(id, false)} />
              <span title={id}>当前项目不可用 · {id}</span>
            </label>
          ))}
        </div>
      )}
      <KnowledgeImport dialog={dialog} onImport={onImport} />
    </section>
  );
}

function KnowledgeImport({ dialog, onImport }: any) {
  const titleId = useId();
  const [kind, setKind] = useState("files");
  const [name, setName] = useState("");
  const [content, setContent] = useState("");
  const [paths, setPaths] = useState<any>([]);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");

  function reset() {
    setKind("files");
    setName("");
    setContent("");
    setPaths([]);
    setError("");
  }

  async function chooseFiles() {
    setError("");
    setPhase("picking");
    try {
      const files = await invoke<any>("knowledge.pickSources", { directory: false });
      if (!files.length) return;
      setPaths(files);
      setName(
        (current) =>
          current ||
          files[0]
            .split(/[\\/]/)
            .at(-1)
            .replace(/\.[^.]+$/, "")
            .slice(0, 100),
      );
    } catch (error) {
      setError(String(error?.message || error));
    } finally {
      setPhase("");
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (phase) return;
    setError("");
    if (!name.trim() || (kind === "files" ? !paths.length : !content.trim())) {
      setError("请填写知识库名称并提供资料。");
      return;
    }
    setPhase("importing");
    try {
      const sources: any[] = [kind === "files" ? { kind, paths } : { kind, text: content }];
      const resource = await invoke<any>("knowledge.save", { name: name.trim(), sources });
      onImport({ id: resource.id, name: resource.name, kind: "knowledge" });
      dialog.current.close();
    } catch (error) {
      setError(String(error?.message || error));
    } finally {
      setPhase("");
    }
  }

  return (
    <dialog
      ref={dialog}
      className="lumo-confirm knowledge-import"
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (phase) event.preventDefault();
      }}
      onClose={reset}
    >
      <form onSubmit={submit}>
        <h2 id={titleId}>导入共享知识</h2>
        <div role="group" aria-label="资料类型" className="knowledge-types">
          <Button
            type="button"
            aria-pressed={kind === "files"}
            disabled={Boolean(phase)}
            onClick={() => setKind("files")}
          >
            文档
          </Button>
          <Button
            type="button"
            aria-pressed={kind === "text"}
            disabled={Boolean(phase)}
            onClick={() => setKind("text")}
          >
            文本
          </Button>
        </div>
        <label className="field">
          <span>知识库名称</span>
          <Input
            required
            maxLength={100}
            disabled={Boolean(phase)}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {kind === "files" ? (
          <div className="knowledge-source">
            <Button
              type="button"
              className="secondary"
              disabled={Boolean(phase)}
              onClick={() => void chooseFiles()}
            >
              {phase === "picking" ? "正在选择…" : paths.length ? "重新选择文档" : "选择文档"}
            </Button>
            {paths.length > 0 && (
              <ul aria-label="已选文档">
                {paths.map((path) => (
                  <li key={path}>{path.split(/[\\/]/).at(-1)}</li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <label className="field">
            <span>资料内容</span>
            <Textarea
              required
              disabled={Boolean(phase)}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
        )}
        {error && (
          <MessageFeedback>{error}</MessageFeedback>
        )}
        <footer>
          <Button
            type="button"
            className="secondary"
            disabled={Boolean(phase)}
            onClick={() => dialog.current.close()}
          >
            取消
          </Button>
          <Button type="submit" className="primary" disabled={Boolean(phase)}>
            {phase === "importing" ? "正在导入…" : "导入并关联"}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
