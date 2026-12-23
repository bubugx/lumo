import { useId, useState } from "react";
import { Button, Input, Textarea } from "@lumo/ui";
import {
  ArrowUpRight,
  Braces,
  Check,
  ChevronDown,
  Clock3,
  FlaskConical,
  Plug,
  MessageSquare,
  Play,
  Puzzle,
} from "lucide-react";
import { Select } from "./Select";
import { Modal } from "./Modal";
import { ExternalTaskSettings } from "./ExternalTaskSettings";
import { useHub } from "../lib/store";
import { taskInboxAgentOptions } from "../lib/task-inbox-availability";
import { call, errorText, uid } from "../lib/bridge";
import { saveScheduledTask, runScheduledTask } from "../lib/schedules";
import { useTaskInbox } from "../lib/task-inbox";
const instruction =
  "检查当前项目，找出值得处理且有证据的问题。记录问题影响、复现方式和建议处理要求。本轮只检查，不修改项目。";
const sources = [
  { id: "schedule", label: "定时检查", icon: Clock3 },
  { id: "mcp", label: "外部 MCP / HTTP", icon: Plug },
  { id: "channel", label: "聊天渠道", icon: MessageSquare },
  { id: "plugin", label: "插件接入", icon: Puzzle },
] as const;
type Source = (typeof sources)[number]["id"];
type Receipt = { id?: string; steps: string[] };
export function TaskInboxSources({
  open,
  onClose,
  onOpen,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const hub = useHub();
  const tabsId = useId();
  const [source, setSource] = useState<Source>("schedule");
  const [testWorkspace, setTestWorkspace] = useState(hub.activeWorkspace || "");
  const selectSource = (next: Source) => {
    setSource(next);
    document.getElementById(`${tabsId}-tabs`)?.closest(".modal-body")?.scrollTo({ top: 0 });
  };
  const proposals = useTaskInbox((state) => state.page.items);
  const [testScheduleId, setTestScheduleId] = useState("");
  const testSchedule = hub.schedules?.find((task) => task.id === testScheduleId);
  const testRun = testSchedule?.runs[0];
  const testProposal = proposals.find((item) => item.source.sessionId === testRun?.sessionId);
  const agentOptions = taskInboxAgentOptions(hub.agents, hub.detections);
  const [workspace, setWorkspace] = useState(hub.activeWorkspace || ""),
    [agent, setAgent] = useState(
      () => agentOptions.find((option) => !option.disabled)?.value || "",
    );
  const canRunCheck =
    !!workspace && agentOptions.some((option) => option.value === agent && !option.disabled);
  const [name, setName] = useState("项目例行检查"),
    [prompt, setPrompt] = useState(instruction);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<Partial<Record<Source, string>>>({});
  const [receipts, setReceipts] = useState<Partial<Record<Source, Receipt>>>({});
  const error = errors[source],
    receipt = receipts[source];
  const setError = (value: string) => setErrors((state) => ({ ...state, [source]: value }));
  const setReceipt = (value?: Receipt) => setReceipts((state) => ({ ...state, [source]: value }));
  const perform = async (kind: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(kind);
    setError("");
    setReceipt(undefined);
    if (source === "schedule") setTestScheduleId("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal title="接入与测试" open={open} onClose={onClose} className="task-inbox-source-modal">
      <section className="inbox-sources" aria-label="接入与通道测试">
        <div
          id={`${tabsId}-tabs`}
          className="inbox-source-tabs"
          role="tablist"
          aria-label="任务接入方式"
        >
          {sources.map(({ id, label, icon: Icon }, index) => (
            <Button
              key={id}
              type="button"
              role="tab"
              id={`${tabsId}-${id}`}
              aria-controls={`${tabsId}-${id}-panel`}
              aria-selected={source === id}
              tabIndex={source === id ? 0 : -1}
              onClick={() => selectSource(id)}
              onKeyDown={(event) => {
                const next =
                  event.key === "ArrowRight"
                    ? (index + 1) % sources.length
                    : event.key === "ArrowLeft"
                      ? (index + sources.length - 1) % sources.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? sources.length - 1
                          : -1;
                if (next < 0) return;
                event.preventDefault();
                selectSource(sources[next].id);
                document.getElementById(`${tabsId}-${sources[next].id}`)?.focus();
              }}
            >
              <Icon size={14} />
              {label}
            </Button>
          ))}
        </div>
        <div className="inbox-source-config" hidden={source !== "schedule"}>
          <div className="inbox-field">
            <span>接入项目</span>
            <Select
              label="接入项目"
              value={workspace}
              onValueChange={setWorkspace}
              disabled={!!busy}
              options={[
                { value: "", label: "请选择项目" },
                ...hub.workspaces
                  .filter((w) => !w.hidden)
                  .map((w) => ({ value: w.id, label: w.name })),
              ]}
            />
          </div>
          <div className="inbox-field" hidden={source !== "schedule"}>
            <span>检查执行器</span>
            <Select
              label="检查执行器"
              classes={{ menu: "select-content inbox-agent-menu" }}
              value={agent}
              placeholder={
                agent
                  ? "原执行器不可用"
                  : agentOptions.length
                    ? "请选择执行器"
                    : "暂无已安装的执行器"
              }
              onValueChange={setAgent}
              disabled={!!busy}
              options={agentOptions}
            />
          </div>
        </div>
        <article
          className="inbox-source-section"
          role="tabpanel"
          id={`${tabsId}-schedule-panel`}
          aria-labelledby={`${tabsId}-schedule`}
          hidden={source !== "schedule"}
        >
          <h2>
            <Clock3 size={17} />
            定时检查
          </h2>
          <p>
            在定时任务中将“输出目标”选择为“任务收件箱”。执行器将发现的可执行工作逐项提交。开启自动调度后，待执行任务会自动启动。没有发现时不创建任务。
          </p>
          <label className="inbox-field">
            <span>检查计划名称</span>
            <Input
              value={name}
              aria-label="检查计划名称"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="inbox-field">
            <span>检查指令</span>
            <Textarea
              value={prompt}
              aria-label="检查指令"
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <div className="inbox-source-actions">
            <Button
              className="secondary"
              loading={busy === "schedule"}
              disabled={!!busy || !canRunCheck || !name.trim() || !prompt.trim()}
              onClick={() =>
                void perform("schedule", async () => {
                  const id = uid();
                  await saveScheduledTask({
                    id,
                    name,
                    prompt,
                    outputTarget: "task-inbox",
                    agentId: agent,
                    workspaceId: workspace,
                    profileId: "",
                    permissionMode: "ask",
                    frequency: "daily",
                    time: "09:00",
                    intervalMinutes: 60,
                    enabled: false,
                    nextRun: 0,
                    runs: [],
                  });
                  hub.update({ page: "schedules", scheduleTargetId: id });
                })
              }
            >
              创建检查计划
              <ArrowUpRight size={13} />
            </Button>
            <Button
              className="secondary"
              loading={busy === "test-schedule"}
              disabled={!!busy || !canRunCheck}
              onClick={() =>
                void perform("test-schedule", async () => {
                  const id = uid();
                  await saveScheduledTask({
                    id,
                    name: "收件箱接入测试",
                    outputTarget: "task-inbox",
                    prompt:
                      "这是任务收件箱通道测试，不修改项目。请通过 lumo_tools 搜索并加载 task_inbox 模块，调用 task_inbox_propose，只提交一条待澄清测试项：requestId=inbox-channel-test，stage=clarify，clarificationNote=仅供核对来源，无需执行，title=定时检查通道测试，instruction=确认来源和任务内容后清理此测试项，evidence=来自定时检查执行会话的工具提交。提交成功后结束本次检查。",
                    agentId: agent,
                    workspaceId: workspace,
                    profileId: "",
                    permissionMode: "ask",
                    frequency: "daily",
                    time: "09:00",
                    intervalMinutes: 60,
                    enabled: false,
                    nextRun: 0,
                    runs: [],
                  });
                  setTestScheduleId(id);
                  await runScheduledTask(id, true);
                  setReceipt({
                    steps: [
                      "测试检查已发起",
                      "执行器将调用提案工具提交测试项",
                      "可在定时任务执行记录中核对结果",
                    ],
                  });
                })
              }
            >
              <Play size={13} />
              {busy === "test-schedule" ? "正在发起…" : "运行检查通道测试"}
            </Button>
          </div>
          <small>测试会真实运行所选 Agent；测试计划默认暂停，之后可在定时任务中清理。</small>
        </article>
        <article
          className="inbox-source-section"
          role="tabpanel"
          id={`${tabsId}-mcp-panel`}
          aria-labelledby={`${tabsId}-mcp`}
          hidden={source !== "mcp"}
        >
          <h2>
            <Plug size={17} />
            外部 MCP / HTTP
          </h2>
          <div className="external-task-intro">
            <p>发布脚本、CI 和其他服务可将任务、进度和交付结果写入 Lumo 收件箱。</p>
            <p>首次连接时批准可用的项目和操作，后续调用凭有效令牌在授权范围内提交。</p>
          </div>
          <ExternalTaskSettings
            active={open && source === "mcp"}
            renderTest={(running) => (
              <details className="inbox-source-disclosure inbox-source-panel">
                <summary>
                  <FlaskConical size={16} aria-hidden="true" />
                  测试接口
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <div className="inbox-source-detail-body">
                  <p>
                    {running
                      ? "发送一条待澄清任务，验证 MCP 和 HTTP 都能写入收件箱。"
                      : "请先开启接口，再选择项目发送测试任务。"}
                  </p>
                  <div className="external-task-test">
                    <div className="inbox-field">
                      <span>测试项目</span>
                      <Select
                        label="测试项目"
                        value={testWorkspace}
                        onValueChange={setTestWorkspace}
                        disabled={!!busy}
                        options={[
                          { value: "", label: "请选择项目" },
                          ...hub.workspaces
                            .filter((item) => !item.hidden)
                            .map((item) => ({ value: item.id, label: item.name })),
                        ]}
                      />
                    </div>
                    <Button
                      className="secondary"
                      loading={busy === "mcp"}
                      disabled={!!busy || !testWorkspace || !running}
                      onClick={() =>
                        void perform("mcp", async () => {
                          const value = await call<{ id: string; steps: string[] }>(
                            "control_mcp_test_proposal",
                            { projectId: testWorkspace },
                          );
                          setReceipt(value);
                        })
                      }
                    >
                      {busy === "mcp" ? "正在测试…" : "发送测试任务"}
                    </Button>
                  </div>
                </div>
              </details>
            )}
          />
          <details className="inbox-source-disclosure inbox-source-panel">
            <summary>
              <Braces size={16} aria-hidden="true" />
              调用示例与参数
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="inbox-source-detail-body" data-selectable="true">
              <p>
                MCP 调用工具 <code>lumo_propose_task</code>。HTTP 使用{" "}
                <code>POST /v1/task-inbox/items</code>。两种方式都使用客户端的 OAuth 访问令牌。
              </p>
              <p>下例使用「登记进度与交付」权限，将外部检查结果写入待审核。</p>
              <pre>
                {JSON.stringify(
                  {
                    requestId: "your-stable-event-id",
                    projectId: "已授权的项目 ID",
                    title: "验收检查报告",
                    instruction: "核对检查结果和处理记录。",
                    stage: "review",
                    evidence: "检查已完成，结果见报告 #123。",
                  },
                  null,
                  2,
                )}
              </pre>
              <p>HTTP 调用可将上面的 JSON 保存为 proposal.json，并粘贴已开启的 HTTP 提交地址。</p>
              <pre>{`curl -X POST '<HTTP 提交地址>' \\
  -H 'Authorization: Bearer <OAuth access token>' \\
  -H 'Content-Type: application/json' \\
  -H 'Accept: application/json' \\
  --data-binary @proposal.json`}</pre>
              <p>
                「提交任务」权限（<code>lumo:propose</code>）支持省略 <code>stage</code>，也可指定{" "}
                <code>clarify</code>（待澄清）或 <code>ready</code>（待执行）。待澄清可填{" "}
                <code>clarificationNote</code>，待执行须填写 <code>agentId</code>。
              </p>
              <p>
                「登记进度与交付」权限（<code>lumo:task-record</code>）支持 <code>running</code>
                （执行中）、<code>review</code>（待审核）和 <code>done</code>
                （已完成），须填写 <code>evidence</code> 作为依据。
              </p>
              <p>同一事件重试时沿用原 requestId 和内容。提交回执的 stage 表示任务所在阶段。</p>
              {hub.agents.length > 0 && (
                <dl className="external-task-agent-ids">
                  <dt>执行器 ID</dt>
                  {hub.agents.map((item) => (
                    <dd key={item.id}>
                      <span>{item.name}</span> <code>{item.id}</code>
                    </dd>
                  ))}
                </dl>
              )}
            </div>
          </details>
        </article>
        <article
          className="inbox-source-section"
          role="tabpanel"
          id={`${tabsId}-channel-panel`}
          aria-labelledby={`${tabsId}-channel`}
          hidden={source !== "channel"}
        >
          <h2>
            <MessageSquare size={17} />
            聊天渠道
          </h2>
          <p>
            已授权的微信、飞书、钉钉、Slack 等聊天渠道发送 <code>/propose 任务内容</code>
            ，消息会进入收件箱并返回接收回执。发送 <code>/task 任务内容</code>{" "}
            继续按原有授权直接执行。
          </p>
          <Button
            className="secondary"
            onClick={() =>
              hub.update({ page: "settings", settingsTarget: { tab: "notifications" } })
            }
          >
            配置并测试聊天渠道
            <ArrowUpRight size={13} />
          </Button>
        </article>
        <article
          className="inbox-source-section"
          role="tabpanel"
          id={`${tabsId}-plugin-panel`}
          aria-labelledby={`${tabsId}-plugin`}
          hidden={source !== "plugin"}
        >
          <h2>
            <Puzzle size={17} />
            插件接入
          </h2>
          <p>
            插件声明 <code>tasks.propose</code> 权限后可以提交任务，并用 <code>stage</code>
            指定初始看板阶段。
          </p>
          <details className="inbox-source-disclosure">
            <summary>
              查看插件调用示例
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="inbox-source-detail-body">
              <pre>{`await lumo.invoke('tasks.propose', {
  idempotencyKey: 'sync-report-123',
  draft: {
    title: '验收同步报告', instruction: '核对失败记录的处理结论'
  },
  stage: 'review',
  evidence: '同步检查已完成，报告中列出的 3 条失败记录已复核'
});`}</pre>
              <p>执行中需要填写进度依据，待审核和已完成需要填写交付依据。</p>
            </div>
          </details>
        </article>
        {error && (
          <p role="alert" className="inbox-source-error">
            {error}
          </p>
        )}
        {receipt && (
          <div className="inbox-source-receipt" role="status">
            {receipt.steps.map((step) => (
              <p key={step}>
                <Check size={14} />
                {step}
              </p>
            ))}
            {receipt.id && (
              <Button className="secondary" onClick={() => onOpen(receipt.id!)}>
                查看测试任务
                <ArrowUpRight size={13} />
              </Button>
            )}
            {source === "schedule" && testSchedule && (
              <>
                <p>
                  {testProposal ? <Check size={14} /> : <Clock3 size={14} />}
                  {testProposal
                    ? "提案已进入收件箱，定时检查通道通过"
                    : testRun?.status === "completed"
                      ? "检查已完成，本轮未收到提案，请查看执行结果"
                      : testRun?.status === "error"
                        ? "检查执行失败，请查看运行记录"
                        : "等待执行器提交提案回执…"}
                </p>
                <Button
                  className="secondary"
                  onClick={() =>
                    testProposal
                      ? onOpen(testProposal.id)
                      : hub.update({ page: "schedules", scheduleTargetId: testSchedule.id })
                  }
                >
                  {testProposal ? "查看测试任务" : "查看测试运行"}
                </Button>
              </>
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
