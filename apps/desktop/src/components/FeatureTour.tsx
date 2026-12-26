import { t as translate } from "../lib/i18n";
import { Button as UiButton } from "@lumo/ui";
import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  Clock3,
  Code2,
  FileText,
  FolderOpen,
  Globe2,
  Laptop,
  Layers3,
  ListChecks,
  MessageSquare,
  Palette,
  Smartphone,
  Sparkles,
  TerminalSquare,
  Users,
  Wand2,
  Workflow,
} from "lucide-react";
import { Companion } from "./Companion";
import { AgentImport } from "./AgentImport";
import type { CompanionState } from "../lib/companion-motion";
import { desktop } from "../lib/bridge";
const steps = [
  {
    id: "welcome",
    get eyebrow() {
      return translate("你好，这里是 Lumo", "Hello, this is Lumo");
    },
    get title() {
      return (
        <>
          {translate("从一句话，", "In a word,")}
          <br />
          {translate("到可检查的成果。", "To detectable results.")}
        </>
      );
    },
    get description() {
      return translate(
        "新建会话，选择 Agent、模型和权限。已有本地 CLI 可去「设置 → Agents」重新检测。",
        "Creates a new session, selecting Agent, Model and Permissions. Local CLI can be re-checked by Setup  ⁇ Agents.",
      );
    },
    state: "idle",
    icon: Sparkles,
    get caption() {
      return translate("会话 · 任务 · 工具 · 交付", "Sessions • Tasks. Tools. Delivery");
    },
    chips: [
      {
        icon: MessageSquare,
        get label() {
          return translate("Agent 与模型", "Agent & Model");
        },
      },
      {
        icon: ListChecks,
        get label() {
          return translate("任务与成果", "Mandate and results");
        },
      },
      {
        icon: Sparkles,
        get label() {
          return translate("Lumo 管家", "Lumo Assistant");
        },
      },
    ],
    features: [
      {
        icon: FolderOpen,
        get text() {
          return translate(
            "侧栏「添加项目」可拖入文件或目录，也可只填名称",
            'Sidebar "Add Item" can drag into a file or directory, or just fill out a name',
          );
        },
      },
      {
        icon: Sparkles,
        get text() {
          return translate(
            "打开 Lumo 管家，或在单人会话选择 @lumo 交办工作",
            "Open Lumo Assistant, or mention @lumo in a single-agent session to delegate work.",
          );
        },
      },
    ],
  },
  {
    id: "workbench",
    get eyebrow() {
      return translate("让专业工具参与工作", "Involving professional tools");
    },
    get title() {
      return (
        <>
          {translate("文档、设计与代码，", "Document, design and code.")}
          <br />
          {translate("都能成为成果。", "Can all become deliverables.")}
        </>
      );
    },
    get description() {
      return translate(
        "在「工具配置」管理 MCP、Skills 和项目资源。按需启用插件，在右侧查看工具结果和交付文件。",
        "Manages MCP, Skills and project resources in Tools Configuration. Enables plugins as required to view tool results and delivery files on the right.",
      );
    },
    state: "running",
    icon: Layers3,
    get caption() {
      return translate(
        "需求 · 设计稿 · 办公文件 · 网页与代码",
        "• Design drafts, office files, web pages and codes",
      );
    },
    chips: [],
    features: [
      {
        icon: Palette,
        get text() {
          return translate(
            "启用需求空间、Design，编辑需求和设计稿",
            "Enable request space, Design, edit needs and drafts",
          );
        },
      },
      {
        icon: FileText,
        get text() {
          return translate(
            "生成 Word、PPT、Excel，直接预览交付文件",
            "Generate Word, PPT, Excel, and preview deliverable files directly.",
          );
        },
      },
      {
        icon: Globe2,
        get text() {
          return translate(
            "结合终端、浏览器和代码托管，开发并验证结果",
            "Develop and validate results in conjunction with terminals, browsers and code hosting",
          );
        },
      },
    ],
  },
  {
    id: "team",
    get eyebrow() {
      return translate("从会话跟进到任务", "Follow a session into its task");
    },
    get title() {
      return (
        <>
          {translate("任务有人接，", "Task taken by someone,")}
          <br />
          {translate("成果有人验。", "The results have been tested.")}
        </>
      );
    },
    get description() {
      return translate(
        "可把会话关联到任务，或让管家为项目工作安排独立执行。打开「已安排的工作」跟进进度和待处理事项。",
        "Link a session to a task, or ask Lumo Assistant to schedule independent work for a project. Open Scheduled work to track progress and items that need attention.",
      );
    },
    state: "thinking",
    icon: Users,
    get caption() {
      return translate(
        "任务看板 · 角色分工 · 交接与验收",
        "Task board · Role allocation · Handover and acceptance",
      );
    },
    chips: [],
    features: [
      {
        icon: ListChecks,
        get text() {
          return translate(
            "在任务看板按队列跟进，验收通过后标为完成",
            "Follow the queue on the task board, mark as completed after acceptance.",
          );
        },
      },
      {
        icon: Users,
        get text() {
          return translate(
            "用 @角色 指派工作，或开启角色模式协作与交接",
            "Use @role to assign tasks or collaborate and hand over with role mode",
          );
        },
      },
    ],
  },
  {
    id: "automation",
    get eyebrow() {
      return translate("把例行工作交给计划", "Let the execution computer handle routine tasks");
    },
    get title() {
      return (
        <>
          {translate("设好时间，", "# Set the time #")}
          <br />
          {translate("持续收到成果。", "Results received on an ongoing basis.")}
        </>
      );
    },
    get description() {
      return translate(
        "日报、巡检和资料整理可以按计划执行。也可以让 Agent 帮你创建定时任务，核对执行内容、时间和权限后再启用。",
        "Daily reports, inspections, and document organization can be scheduled. Agents can also create scheduled tasks, review the execution content, time, and permissions before enabling.",
      );
    },
    state: "running",
    icon: Clock3,
    get caption() {
      return translate(
        "定时任务 · 工作流 · 执行记录",
        "Onboarding Scheduled tasks · Workflow · Execution records.",
      );
    },
    chips: [
      {
        icon: Clock3,
        get label() {
          return translate("每天 09:00", "0.9 per day");
        },
      },
      {
        icon: Workflow,
        get label() {
          return translate("复用工作流", "Reuse workflow");
        },
      },
      {
        icon: Bell,
        get label() {
          return translate("查看结果通知", "View Results Notification");
        },
      },
    ],
    features: [
      {
        icon: Clock3,
        get text() {
          return translate(
            "设置运行时间、重复频率与不执行的时段",
            "Set run time, repeat frequency and non-execution period",
          );
        },
      },
      {
        icon: Workflow,
        get text() {
          return translate(
            "用工作流复用步骤，用 /goal、/loop 持续推进",
            "Use workflows to reuse steps, use /goal, /loop to continue",
          );
        },
      },
      {
        icon: Bell,
        get text() {
          return translate(
            "选择通知渠道，查看执行记录与待审查结果",
            "Select the notification channel to view the performance record and the results of the review pending",
          );
        },
      },
    ],
    get note() {
      return translate(
        "计划由电脑上的 Lumo 调度，退出或休眠后不会继续执行。",
        "The plan is scheduled to be carried out by Lumo on the computer and will not continue after exit or hibernation.",
      );
    },
  },
  {
    id: "devices",
    get eyebrow() {
      return translate("换个设备，接着跟进", "Change the equipment and follow up.");
    },
    get title() {
      return (
        <>
          {translate("电脑上执行，", "Execute on the computer,")}
          <br />
          {translate("随时跟进进展。", "Keep track of progress at any time.")}
        </>
      );
    },
    get description() {
      return translate(
        "在执行电脑的「设置 → 设备与协作」里，用「移动端连接」配对手机，或在「电脑连接与协作」中配对电脑。首次连接需在执行电脑确认。",
        'On the execution computer\'s "Settings → Device and Collaboration", pair the phone using "Mobile Device Connection", or on "Computer Connection and Collaboration". First connection requires confirmation on the execution computer.',
      );
    },
    state: "idle",
    icon: Laptop,
    get caption() {
      return translate(
        "手机扫码 · 电脑配对 · 原会话继续",
        "Cell phone sweep, computer pairing, back to back.",
      );
    },
    chips: [
      {
        icon: Laptop,
        get label() {
          return translate("工作电脑", "Work computer");
        },
      },
      {
        icon: Smartphone,
        get label() {
          return translate("手机跟进", "Cell phone follow.");
        },
      },
      {
        icon: MessageSquare,
        get label() {
          return translate("继续原会话", "Continue the original session");
        },
      },
    ],
    features: [
      {
        icon: Smartphone,
        get text() {
          return translate(
            "手机底部「管家」可交办工作、跟进进度和处理待办",
            "Open Assistant at the bottom of the mobile app to delegate work, track progress, and review action items.",
          );
        },
      },
      {
        icon: Laptop,
        get text() {
          return translate(
            "连接其他电脑，继续原会话或分派独立任务",
            "Connect to other computers, continue the original session or assign separate tasks",
          );
        },
      },
      {
        icon: FileText,
        get text() {
          return translate(
            "项目与执行留在所属电脑，文件不会自动同步",
            "Projects and agents stay on the owning computer, files will not be automatically synced",
          );
        },
      },
    ],
    get note() {
      return translate(
        "远程操作需要执行电脑在线并运行 Lumo。",
        "Remote operations require the implementation of computers online and run Lumo.",
      );
    },
  },
  {
    id: "import",
    get eyebrow() {
      return translate(
        "接入 Agent，带上已有积累",
        "Connect to the Agent, bring along existing accumulation",
      );
    },
    get title() {
      return (
        <>
          {translate("熟悉的配置，", "A familiar configuration,")}
          <br />
          {translate("之前的工作。", "From the previous work.")}
        </>
      );
    },
    get description() {
      return translate(
        "在「设置 → Agents」检测、安装并登录本地 Agent，或在「A2A Agent」导入 Agent Card、填写服务地址。也可以在下方导入已有资源与历史会话。",
        "Detect, install, and sign in to local agents in Settings → Agents. For A2A, import an Agent Card and enter the service address. You can also import existing resources and session history below.",
      );
    },
    state: "completed",
    icon: Check,
    get caption() {
      return translate(
        "配置与历史按需导入，已有工作接着做",
        "Onboarding Configure and import with past history, continue work.",
      );
    },
    chips: [],
    features: [],
  },
] as const;
export function FeatureTour({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const data = steps[step];
  const lastStep = step === steps.length - 1;
  const CaptionIcon = data.icon;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="onboarding-shade" />
        <Dialog.Content
          ref={dialog}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            dialog.current?.focus();
          }}
          className={`onboarding step-${data.id}${desktop && /Mac/.test(navigator.platform) ? " native-mac" : ""}`}
          aria-describedby="onboarding-description"
        >
          <header className="onboarding-header" data-tauri-drag-region>
            <span className="onboarding-brand">
              <Wand2 size={18} /> Lumo
            </span>
            <UiButton className="text-button" onClick={onClose}>
              {translate("跳过引导", "Skip Guide")}
            </UiButton>
          </header>
          <div className="onboarding-body">
            <div className="onboarding-stage" aria-hidden="true">
              <div className="welcome-aura aura-one" />
              <div className="welcome-aura aura-two" />
              <div className="welcome-orbit orbit-one" />
              <div className="welcome-orbit orbit-two" />
              <div
                className={`onboarding-companion ${data.id === "workbench" || data.id === "team" ? "scene-hidden" : ""}`}
              >
                <Companion status={data.state as CompanionState} interactive={false} />
              </div>
              {data.chips.length > 0 && (
                <div className="welcome-capabilities">
                  {data.chips.map(({ icon: Icon, label }, index) => (
                    <span
                      className={`floating-chip chip-${["one", "two", "three"][index]}`}
                      key={label}
                    >
                      <Icon size={15} />
                      {label}
                    </span>
                  ))}
                </div>
              )}
              {data.id === "workbench" && <WorkbenchScene />}
              {data.id === "team" && <TeamScene />}
              <div className="onboarding-stage-caption">
                <CaptionIcon size={13} />
                {data.caption}
              </div>
            </div>
            <div className="onboarding-content" key={step}>
              <div className="onboarding-copy">
                <span className="onboarding-eyebrow">{data.eyebrow}</span>
                <Dialog.Title className="onboarding-title">{data.title}</Dialog.Title>
                <Dialog.Description id="onboarding-description" className="onboarding-description">
                  {data.description}
                </Dialog.Description>
                {data.features.length > 0 && (
                  <div className="onboarding-feature-list">
                    {data.features.map(({ icon: Icon, text }) => (
                      <span key={text}>
                        <Icon size={16} />
                        {text}
                      </span>
                    ))}
                  </div>
                )}
                {"note" in data && <p className="onboarding-note">{data.note}</p>}
                {data.id === "team" && (
                  <div className="team-example">
                    <small>
                      {translate("比如，开始一个需求", "For example, start a requirement")}
                    </small>
                    <div>
                      <span>{translate("产品梳理", "Product Combination")}</span>
                      <ArrowRight size={13} />
                      <span>{translate("开发实现", "Development Achieved")}</span>
                      <ArrowRight size={13} />
                      <span>{translate("独立复核", "Independent review")}</span>
                    </div>
                    <p>
                      {translate(
                        "交接保留来源和产物，检查结果后再确认完成。",
                        "Retention sources and products are handed over, the results of which are later confirmed.",
                      )}
                    </p>
                  </div>
                )}
                {data.id === "import" && <AgentImport />}
              </div>
            </div>
          </div>
          <footer className="onboarding-footer">
            <div
              className="onboarding-steps"
              role="group"
              aria-label={translate("引导步骤", "Lead steps")}
            >
              {steps.map((_, i) => (
                <UiButton
                  key={i}
                  className={i === step ? "active" : ""}
                  aria-label={translate("第 {0} 步", "{0} Step", i + 1)}
                  aria-current={i === step ? "step" : undefined}
                  onClick={() => setStep(i)}
                />
              ))}
            </div>
            <div className="onboarding-actions">
              {step > 0 && (
                <UiButton className="secondary" onClick={() => setStep((s) => s - 1)}>
                  <ArrowLeft size={15} />
                  {translate("上一步", "Previous")}
                </UiButton>
              )}
              <UiButton
                className="primary"
                onClick={() => (lastStep ? onClose() : setStep((s) => s + 1))}
              >
                {lastStep
                  ? translate("开始使用 Lumo", "Get started with Lumo")
                  : step === 0
                    ? translate("认识 Lumo", "Introduce Lumo")
                    : translate("继续", "Continue")}
                <ArrowRight size={15} />
              </UiButton>
            </div>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function WorkbenchScene() {
  return (
    <div className="welcome-workbench">
      <div className="mini-titlebar">
        <i />
        <i />
        <i />
        <span>Lumo</span>
      </div>
      <div className="mini-workbench-body">
        <aside>
          <span />
          <span />
          <b />
          <span />
          <span />
        </aside>
        <main>
          <div className="mini-user">
            {translate(
              "把这份需求做成可检查的成果",
              "Turn this requirement into a checkable deliverable",
            )}
          </div>
          <div className="mini-reply">
            <Sparkles size={14} />
            <div>
              <span />
              <span />
              <span />
            </div>
          </div>
          <div className="mini-code">
            <code>
              <em>{translate("需求说明", "Statement of needs")}</em>.md
            </code>
            <code>
              <em>{translate("交互设计", "Interactive design")}</em>.design
            </code>
            <code>
              <em>{translate("项目提案", "Project proposals")}</em>.docx
            </code>
            <div className="mini-scanline" />
          </div>
          <div className="mini-compose">
            <span>{translate("描述下一个想法…", "Describe the next idea…")}</span>
            <ArrowRight size={12} />
          </div>
        </main>
        <section>
          <div>
            <TerminalSquare size={12} />
            {translate("终端", "Terminal")}
          </div>
          <code>
            <span>✓</span> ready
          </code>
          <code>
            <span>✓</span> checked
          </code>
          <code className="mini-cursor">_</code>
        </section>
      </div>
      <span className="scene-callout">
        <Check size={12} />
        {translate("查看成果，也检查过程", "View results and check processes")}
      </span>
    </div>
  );
}
function TeamScene() {
  return (
    <div className="welcome-team">
      <svg viewBox="0 0 420 320" fill="none">
        <path
          d="M210 160L90 65M210 160L335 80M210 160L320 265M210 160L95 255"
          className="team-connections"
        />
        <circle className="team-orbit-dot" r="4">
          <animateMotion dur="4s" repeatCount="indefinite" path="M90 65L210 160L335 80" />
        </circle>
        <circle className="team-orbit-dot second" r="4">
          <animateMotion dur="5s" repeatCount="indefinite" path="M320 265L210 160L95 255" />
        </circle>
      </svg>
      <div className="team-hub">
        <Wand2 size={29} />
        <span>Lumo</span>
      </div>
      <div className="team-role role-product">
        <FileText size={21} />
        <span>{translate("产品", "Products")}</span>
      </div>
      <div className="team-role role-engineer">
        <Code2 size={21} />
        <span>{translate("工程师", "Engineer")}</span>
      </div>
      <div className="team-role role-designer">
        <Sparkles size={21} />
        <span>{translate("设计", "Design")}</span>
      </div>
      <div className="team-role role-tester">
        <Check size={21} />
        <span>{translate("测试", "Test")}</span>
      </div>
      <span className="team-context">
        <MessageSquare size={12} />
        {translate("按需共享交接与成果", "Share handovers and results as required")}
      </span>
    </div>
  );
}
