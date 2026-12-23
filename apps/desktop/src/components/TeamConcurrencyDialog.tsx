import { useState } from "react";
import { Button, Input, MessageFeedback } from "@lumo/ui";
import { errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import {
  maxTeamConcurrency,
  resolveTeamConcurrency,
  saveTeamConcurrency,
  useNextTeamConcurrency,
  validTeamConcurrency,
} from "../lib/team-concurrency";
import type { Session, TeamConcurrency } from "../lib/types";
import { Modal } from "./Modal";
import { Select } from "./Select";

export function concurrencyLabel(policy: TeamConcurrency) {
  if (policy.mode === "custom") return `上限 ${policy.limit} 项`;
  return policy.mode === "auto" ? "自动" : "不限制";
}

const descriptions = {
  auto: "就绪任务并行执行。模型限流时暂缓相关派工，本机内存紧张时暂缓增加并发。",
  unlimited: "就绪任务立即启动。模型限流时也继续派工，可能增加失败率。",
  custom: "空出名额即补派，遇到模型限流时暂缓相关派工。",
};

export function TeamConcurrencyDialog({
  session,
  onClose,
}: {
  session?: Session;
  onClose: () => void;
}) {
  const teamConcurrency = useHub((s) => s.teamConcurrency);
  const global = resolveTeamConcurrency({ teamConcurrency });
  const sessionPolicy = validTeamConcurrency(session?.teamConcurrency);
  const pending = useNextTeamConcurrency((s) => session && s.get(session.id));
  const [once, setOnce] = useState(!!pending);
  const policy = session ? (pending ?? sessionPolicy) : global;
  const inherited = once && sessionPolicy ? sessionPolicy : global;
  const [mode, setMode] = useState<TeamConcurrency["mode"] | "inherit">(policy?.mode ?? "inherit");
  const [limit, setLimit] = useState(() => {
    const initial = policy ?? global;
    return initial.mode === "custom" ? String(initial.limit) : "";
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next: TeamConcurrency | undefined =
        mode === "inherit"
          ? undefined
          : mode === "custom"
            ? { mode, limit: Number(limit) }
            : { mode };
      await saveTeamConcurrency(useHub.getState, next, session?.id, once);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={session ? "当前会话并发设置" : "团队并发设置"} onClose={() => !busy && onClose()}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {session && (
          <label>
            作用范围
            <Select
              label="作用范围"
              disabled={busy}
              value={once ? "once" : "session"}
              onValueChange={(value) => setOnce(value === "once")}
              options={[
                { value: "session", label: "当前会话" },
                { value: "once", label: "仅下一轮" },
              ]}
            />
          </label>
        )}
        <label>
          并发策略
          <Select
            label="并发策略"
            disabled={busy}
            value={mode}
            onValueChange={(value) => setMode(value as typeof mode)}
            options={[
              ...(session
                ? [
                    {
                      value: "inherit",
                      label: `跟随${once ? "会话" : "全局"}（${concurrencyLabel(inherited)}）`,
                    },
                  ]
                : []),
              { value: "auto", label: "自动（推荐）" },
              { value: "unlimited", label: "不限制" },
              { value: "custom", label: "自定义上限" },
            ]}
          />
        </label>
        {mode === "custom" && (
          <label>
            每个团队同时执行的任务数
            <Input
              type="number"
              min={1}
              max={maxTeamConcurrency}
              step={1}
              required
              disabled={busy}
              placeholder={`输入 1 至 ${maxTeamConcurrency} 的整数`}
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
            />
          </label>
        )}
        <p className="form-hint">
          {descriptions[mode === "inherit" ? inherited.mode : mode]}
          所有策略都检查依赖、成员占用和文件冲突。
        </p>
        <p className="form-hint">
          {once
            ? "仅用于本会话下一轮团队任务，启动后恢复原设置。关闭或重新加载窗口会清除临时设置。"
            : session
              ? "从下一轮团队任务开始生效，替换当前会话的并发设置。"
              : "适用于所有跟随全局设置的团队，从下一轮团队任务开始生效。"}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          <Button className="secondary" type="button" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button className="primary" type="submit" disabled={busy} loading={busy}>
            保存
          </Button>
        </div>
      </form>
    </Modal>
  );
}
