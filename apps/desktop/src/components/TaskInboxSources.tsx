import { t as translate } from "../lib/i18n";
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
const instruction = () =>
  translate(
    "检查当前项目，找出值得处理且有证据的问题。记录问题影响、复现方式和建议处理要求。本轮只检查，不修改项目。",
    "Check the current project to identify issues worth handling with evidence. Record the impact of the issue, the steps to reproduce, and the recommended handling requirements. This round is for checking only, not for modifying the project.",
  );
const sources = [
  {
    id: "schedule",
    get label() {
      return translate("定时检查", "Time check.");
    },
    icon: Clock3,
  },
  {
    id: "mcp",
    get label() {
      return translate("外部 MCP / HTTP", "External MCP/HTTP");
    },
    icon: Plug,
  },
  {
    id: "channel",
    get label() {
      return translate("聊天渠道", "Channels for chat");
    },
    icon: MessageSquare,
  },
  {
    id: "plugin",
    get label() {
      return translate("插件接入", "Plugin Access");
    },
    icon: Puzzle,
  },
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
  const [name, setName] = useState(translate("项目例行检查", "Routine project review")),
    [prompt, setPrompt] = useState(instruction());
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
    <Modal
      title={translate("接入与测试", "Integration & testing")}
      open={open}
      onClose={onClose}
      className="task-inbox-source-modal"
    >
      <section
        className="inbox-sources"
        aria-label={translate("接入与通道测试", "Access and access tests")}
      >
        <div
          id={`${tabsId}-tabs`}
          className="inbox-source-tabs"
          role="tablist"
          aria-label={translate("任务接入方式", "Task access method")}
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
            <span>{translate("接入项目", "Access project")}</span>
            <Select
              label={translate("接入项目", "Access project")}
              value={workspace}
              onValueChange={setWorkspace}
              disabled={!!busy}
              options={[
                { value: "", label: translate("请选择项目", "Please select the item") },
                ...hub.workspaces
                  .filter((w) => !w.hidden)
                  .map((w) => ({ value: w.id, label: w.name })),
              ]}
            />
          </div>
          <div className="inbox-field" hidden={source !== "schedule"}>
            <span>{translate("检查执行器", "Check executor")}</span>
            <Select
              label={translate("检查执行器", "Check executor")}
              classes={{ menu: "select-content inbox-agent-menu" }}
              value={agent}
              placeholder={
                agent
                  ? translate("原执行器不可用", "Original executor not available")
                  : agentOptions.length
                    ? translate("请选择执行器", "Please select the executor")
                    : translate("暂无已安装的执行器", "There are currently no installed executors")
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
            {translate("定时检查", "Time check.")}
          </h2>
          <p>
            {translate(
              "在定时任务中将“输出目标”选择为“任务收件箱”。执行器将发现的可执行工作逐项提交。开启自动调度后，待执行任务会自动启动。没有发现时不创建任务。",
              'Select the output target in a time task as the " task inbox ". The executor will submit each item of executable found. When auto-scheduled, the task will start automatically. If not found, the task will not be created.',
            )}
          </p>
          <label className="inbox-field">
            <span>{translate("检查计划名称", "Check schedule name")}</span>
            <Input
              value={name}
              aria-label={translate("检查计划名称", "Check schedule name")}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="inbox-field">
            <span>{translate("检查指令", "Check Command")}</span>
            <Textarea
              value={prompt}
              aria-label={translate("检查指令", "Check Command")}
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
              {translate("创建检查计划", "Create check plan")}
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
                    name: translate("收件箱接入测试", "Task inbox integration test"),
                    outputTarget: "task-inbox",
                    prompt: translate(
                      "这是任务收件箱通道测试，不修改项目。请通过 lumo_tools 搜索并加载 task_inbox 模块，调用 task_inbox_propose，只提交一条待澄清测试项：requestId=inbox-channel-test，stage=clarify，clarificationNote=仅供核对来源，无需执行，title=定时检查通道测试，instruction=确认来源和任务内容后清理此测试项，evidence=来自定时检查执行会话的工具提交。提交成功后结束本次检查。",
                      "This is a task inbox integration test. Do not modify the project. Use lumo_tools to find and load task_inbox, then call task_inbox_propose once with requestId=inbox-channel-test, stage=clarify, clarificationNote=For source verification only; no action needed, title=Scheduled check integration test, instruction=Remove this test item after verifying its source and contents, and evidence=Tool submission from the scheduled check session. End the check after a successful submission.",
                    ),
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
                      translate("测试检查已发起", "Test check initiated"),
                      translate(
                        "执行器将调用提案工具提交测试项",
                        "Executor will call the proposal tool to submit a test item",
                      ),
                      translate(
                        "可在定时任务执行记录中核对结果",
                        "The results can be reconciled in timed task performance records",
                      ),
                    ],
                  });
                })
              }
            >
              <Play size={13} />
              {busy === "test-schedule"
                ? translate("正在发起…", "Initiating…")
                : translate("运行检查通道测试", "Run the check channel test")}
            </Button>
          </div>
          <small>
            {translate(
              "测试会真实运行所选 Agent；测试计划默认暂停，之后可在定时任务中清理。",
              "The test will actually run the selected Agent; the test plan is suspended by default and can then be cleared in a timed task.",
            )}
          </small>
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
            {translate("外部 MCP / HTTP", "External MCP/HTTP")}
          </h2>
          <div className="external-task-intro">
            <p>
              {translate(
                "发布脚本、CI 和其他服务可将任务、进度和交付结果写入 Lumo 收件箱。",
                "Publish scripts, CI and other services to write tasks, progress and deliverables in the Lumo Inbox.",
              )}
            </p>
            <p>
              {translate(
                "首次连接时批准可用的项目和操作，后续调用凭有效令牌在授权范围内提交。",
                "Approve available projects and operations upon first connection, and submit with a valid token within the authorized scope for subsequent calls.",
              )}
            </p>
          </div>
          <ExternalTaskSettings
            active={open && source === "mcp"}
            renderTest={(running) => (
              <details className="inbox-settings-panel">
                <summary>
                  <FlaskConical size={16} aria-hidden="true" />
                  {translate("测试接口", "Testing interface")}
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <div className="inbox-settings-panel-body">
                  <p>
                    {running
                      ? translate(
                          "发送一条待澄清任务，验证 MCP 和 HTTP 都能写入收件箱。",
                          "Sends a task to clarify that both MCP and HTTP can be written into the inbox.",
                        )
                      : translate(
                          "请先开启接口，再选择项目发送测试任务。",
                          "Please open the interface before selecting a test task for sending the project.",
                        )}
                  </p>
                  <div className="external-task-test">
                    <div className="inbox-field">
                      <span>{translate("测试项目", "Project for testing")}</span>
                      <Select
                        label={translate("测试项目", "Project for testing")}
                        value={testWorkspace}
                        onValueChange={setTestWorkspace}
                        disabled={!!busy}
                        options={[
                          { value: "", label: translate("请选择项目", "Please select the item") },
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
                      {busy === "mcp"
                        ? translate("正在测试…", "Testing...")
                        : translate("发送测试任务", "Send Test Tasks")}
                    </Button>
                  </div>
                </div>
              </details>
            )}
          />
          <details className="inbox-settings-panel">
            <summary>
              <Braces size={16} aria-hidden="true" />
              {translate("调用示例与参数", "Call example and parameter")}
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="inbox-settings-panel-body" data-selectable="true">
              <p>
                {translate("MCP 调用工具 ", "MCP Call Tool ")}
                <code>lumo_propose_task</code>
                {translate("。HTTP 使用", "HTTP uses")} <code>POST /v1/task-inbox/items</code>
                {translate(
                  "。两种方式都使用客户端的 OAuth 访问令牌。",
                  ". Both methods use the client ' s OAuth access token.",
                )}
              </p>
              <p>
                {translate(
                  "下例使用「登记进度与交付」权限，将外部检查结果写入待审核。",
                  'The following example uses the "registry progress and delivery" permission to write the results of an external inspection pending review.',
                )}
              </p>
              <pre>
                {JSON.stringify(
                  {
                    requestId: "your-stable-event-id",
                    projectId: translate("已授权的项目 ID", "Authorized projects ID"),
                    title: translate("验收检查报告", "Receiving and inspection reports"),
                    instruction: translate(
                      "核对检查结果和处理记录。",
                      "Check the results of inspections and process records.",
                    ),
                    stage: "review",
                    evidence: translate(
                      "检查已完成，结果见报告 #123。",
                      "Inspection completed. See report #123.",
                    ),
                  },
                  null,
                  2,
                )}
              </pre>
              <p>
                {translate(
                  "HTTP 调用可将上面的 JSON 保存为 proposal.json，并粘贴已开启的 HTTP 提交地址。",
                  "HTTP calls to save the above JSON as proposal.json and paste the open HTTP submission address.",
                )}
              </p>
              <pre>
                {translate(
                  "curl -X POST '<HTTP 提交地址>' \\\n  -H 'Authorization: Bearer <OAuth access token>' \\\n  -H 'Content-Type: application/json' \\\n  -H 'Accept: application/json' \\\n  --data-binary @proposal.json",
                  "\"Curl-X POST' <HTTP submission address\" \\-H 'Authorization:Bearer <auth access to town>\" \\H 'Content-Type: application/json' \\H 'Accessation/Json' \\-data-binary.json",
                )}
              </pre>
              <p>
                {translate("「提交任务」权限（", '"Submitting Tasks" permission.')}
                <code>lumo:propose</code>
                {translate("）支持省略 ", ") Support for omitted ")}
                <code>stage</code>
                {translate("，也可指定", "also specify ")} <code>clarify</code>
                {translate("（待澄清）或 ", "(To be clarified) or ")}
                <code>ready</code>
                {translate(
                  "（待执行）。待澄清可填",
                  "(To be implemented). Subject to clarification",
                )}{" "}
                <code>clarificationNote</code>
                {translate("，待执行须填写 ", ", must fill out ")}
                <code>agentId</code>。
              </p>
              <p>
                {translate(
                  "「登记进度与交付」权限（",
                  '"Registration of progress and delivery" permission.',
                )}
                <code>lumo:task-record</code>
                {translate("）支持 ", "supports ")}
                <code>running</code>
                {translate("（执行中）、", "(In progress),.")}
                <code>review</code>
                {translate("（待审核）和 ", "(to be reviewed) and ")}
                <code>done</code>
                {translate("（已完成），须填写 ", "(Completed), must be filled in. ")}
                <code>evidence</code>
                {translate(" 作为依据。", " As a reference.")}
              </p>
              <p>
                {translate(
                  "同一事件重试时沿用原 requestId 和内容。提交回执的 stage 表示任务所在阶段。",
                  "Retrying the same event uses the original requestId and content. The stage of the submission receipt indicates the task's stage.",
                )}
              </p>
              {hub.agents.length > 0 && (
                <dl className="external-task-agent-ids">
                  <dt>{translate("执行器 ID", "Executor ID.")}</dt>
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
            {translate("聊天渠道", "Channels for chat")}
          </h2>
          <p>
            {translate(
              "已授权的微信、飞书、钉钉、Slack 等聊天渠道发送 ",
              "Send from an authorized channel such as WeChat, Feishu, DingTalk, or Slack: ",
            )}
            <code>{translate("/propose 任务内容", "/propose task content")}</code>
            {translate(
              "，消息会进入收件箱并返回接收回执。发送 ",
              ", the message will enter the inbox and return to the receiving mail. ",
            )}
            <code>{translate("/task 任务内容", "/task task content.")}</code>{" "}
            {translate(
              "继续按原有授权直接执行。",
              "Continue to be implemented directly under the original mandate.",
            )}
          </p>
          <Button
            className="secondary"
            onClick={() =>
              hub.update({ page: "settings", settingsTarget: { tab: "notifications" } })
            }
          >
            {translate("配置并测试聊天渠道", "Configure and test chat channels.")}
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
            {translate("插件接入", "Plugin Access")}
          </h2>
          <p>
            {translate("插件声明 ", "Plugin declaration ")}
            <code>tasks.propose</code>
            {translate(
              " 权限后可以提交任务，并用 ",
              " You can submit tasks after permission and use them. ",
            )}
            <code>stage</code>
            {translate("指定初始看板阶段。", "Specifies the initial watchboard phase.")}
          </p>
          <details className="inbox-source-disclosure">
            <summary>
              {translate("查看插件调用示例", "View plugin invocation examples.")}
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="inbox-source-detail-body">
              <pre>
                {translate(
                  "await lumo.invoke('tasks.propose', {\n  idempotencyKey: 'sync-report-123',\n  draft: {\n    title: '验收同步报告', instruction: '核对失败记录的处理结论'\n  },\n  stage: 'review',\n  evidence: '同步检查已完成，报告中列出的 3 条失败记录已复核'\n});",
                  ") await lomo.invoke (`tasks.propose', {idempotencyKey: 'sync-report-123', draft: {tile: 'receipt of the simultaneous report', introaction: }, stop: 'review', event: 'Synchronization check completed, 3 failure logs included in the report have been reviewed');",
                )}
              </pre>
              <p>
                {translate(
                  "执行中需要填写进度依据，待审核和已完成需要填写交付依据。",
                  "Progress needs to be filled for tasks awaiting review and completed tasks need deliverables.",
                )}
              </p>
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
                {translate("查看测试任务", "View Test Tasks")}
                <ArrowUpRight size={13} />
              </Button>
            )}
            {source === "schedule" && testSchedule && (
              <>
                <p>
                  {testProposal ? <Check size={14} /> : <Clock3 size={14} />}
                  {testProposal
                    ? translate(
                        "提案已进入收件箱，定时检查通道通过",
                        "The proposal has been entered into the inbox and the passage is checked regularly.",
                      )
                    : testRun?.status === "completed"
                      ? translate(
                          "检查已完成，本轮未收到提案，请查看执行结果",
                          "Completed tasks, no proposals received in this round, please check execution results.",
                        )
                      : testRun?.status === "error"
                        ? translate(
                            "检查执行失败，请查看运行记录",
                            "The check failed. See the run log for details.",
                          )
                        : translate(
                            "等待执行器提交提案回执…",
                            "Waiting for executor to submit proposal reply...",
                          )}
                </p>
                <Button
                  className="secondary"
                  onClick={() =>
                    testProposal
                      ? onOpen(testProposal.id)
                      : hub.update({ page: "schedules", scheduleTargetId: testSchedule.id })
                  }
                >
                  {testProposal
                    ? translate("查看测试任务", "View Test Tasks")
                    : translate("查看测试运行", "View test runs.")}
                </Button>
              </>
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
