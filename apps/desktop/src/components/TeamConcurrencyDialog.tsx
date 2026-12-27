import { t as translate } from "../lib/i18n";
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
  if (policy.mode === "custom") return translate("上限 {0} 项", "Limit {0} items", policy.limit);
  return policy.mode === "auto" ? translate("自动", "Automatic") : translate("不限制", "Unlimited");
}

const descriptions = {
  get auto() {
    return translate(
      "就绪任务并行执行。模型限流时暂缓相关派工，本机内存紧张时暂缓增加并发。",
      "Ready tasks run in parallel. When model throttling occurs, dispatching related tasks is postponed. When the local memory is tight, adding more concurrent tasks is postponed.",
    );
  },
  get unlimited() {
    return translate(
      "就绪任务立即启动。模型限流时也继续派工，可能增加失败率。",
      "Ready tasks will start immediately. Even when the model is throttled, work will continue, which may increase the failure rate.",
    );
  },
  get custom() {
    return translate(
      "空出名额即补派，遇到模型限流时暂缓相关派工。",
      "Reserve a spot to be filled, and dispatch related tasks when model throttling occurs.",
    );
  },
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
    <Modal
      title={
        session
          ? translate("当前会话并发设置", "Current session with settings")
          : translate("团队并发设置", "Team and Send Settings")
      }
      onClose={() => !busy && onClose()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {session && (
          <label>
            {translate("作用范围", "Scope of action")}
            <Select
              label={translate("作用范围", "Scope of action")}
              disabled={busy}
              value={once ? "once" : "session"}
              onValueChange={(value) => setOnce(value === "once")}
              options={[
                { value: "session", label: translate("当前会话", "Current session") },
                { value: "once", label: translate("仅下一轮", "Only next round") },
              ]}
            />
          </label>
        )}
        <label>
          {translate("并发策略", "Concurrency strategy")}
          <Select
            label={translate("并发策略", "Concurrency strategy")}
            disabled={busy}
            value={mode}
            onValueChange={(value) => setMode(value as typeof mode)}
            options={[
              ...(session
                ? [
                    {
                      value: "inherit",
                      label: translate(
                        "跟随{0}（{1}）",
                        "Follow {0} ({1})",
                        once ? translate("会话", "Session") : translate("全局", "Global"),
                        concurrencyLabel(inherited),
                      ),
                    },
                  ]
                : []),
              { value: "auto", label: translate("自动（推荐）", "Automatic (recommended)") },
              { value: "unlimited", label: translate("不限制", "Unlimited") },
              { value: "custom", label: translate("自定义上限", "Custom ceilings") },
            ]}
          />
        </label>
        {mode === "custom" && (
          <label>
            {translate(
              "每个团队同时执行的任务数",
              "Number of simultaneous tasks performed by each team",
            )}
            <Input
              type="number"
              min={1}
              max={maxTeamConcurrency}
              step={1}
              required
              disabled={busy}
              placeholder={translate(
                "输入 1 至 {0} 的整数",
                "Enter an integer number from 1 to {0}",
                maxTeamConcurrency,
              )}
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
            />
          </label>
        )}
        <p className="form-hint">
          {descriptions[mode === "inherit" ? inherited.mode : mode]}
          {translate(
            "所有策略都检查依赖、成员占用和文件冲突。",
            "All strategies examine dependency, membership occupancy and document conflicts.",
          )}
        </p>
        <p className="form-hint">
          {once
            ? translate(
                "仅用于本会话下一轮团队任务，启动后恢复原设置。关闭或重新加载窗口会清除临时设置。",
                "Only for the next round of team tasks in this session, and restores the original settings after startup. Closing or reloading windows clears temporary settings.",
              )
            : session
              ? translate(
                  "从下一轮团队任务开始生效，替换当前会话的并发设置。",
                  "Effective from the next round of team tasks, replaces the current session ' s simultaneous settings.",
                )
              : translate(
                  "适用于所有跟随全局设置的团队，从下一轮团队任务开始生效。",
                  "To apply to all teams following global set-up, effective from the next round of team tasks.",
                )}
        </p>
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div className="modal-actions">
          <Button className="secondary" type="button" disabled={busy} onClick={onClose}>
            {translate("取消", "Cancel")}
          </Button>
          <Button className="primary" type="submit" disabled={busy} loading={busy}>
            {translate("保存", "Save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
