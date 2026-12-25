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
    eyebrow: "你好，这里是 Lumo",
    title: (
      <>
        从一句话，
        <br />
        到可检查的成果。
      </>
    ),
    description: "新建会话，选择 Agent、模型和权限。已有本地 CLI 可去「设置 → Agents」重新检测。",
    state: "idle",
    icon: Sparkles,
    caption: "会话 · 任务 · 工具 · 交付",
    chips: [
      { icon: MessageSquare, label: "Agent 与模型" },
      { icon: ListChecks, label: "任务与成果" },
      { icon: Sparkles, label: "Lumo 管家" },
    ],
    features: [
      { icon: FolderOpen, text: "侧栏「添加项目」可拖入文件或目录，也可只填名称" },
      { icon: Sparkles, text: "打开 Lumo 管家，或在单人会话选择 @lumo 交办工作" },
    ],
  },
  {
    id: "workbench",
    eyebrow: "让专业工具参与工作",
    title: (
      <>
        文档、设计与代码，
        <br />
        都能成为成果。
      </>
    ),
    description:
      "在「工具配置」管理 MCP、Skills 和项目资源。按需启用插件，在右侧查看工具结果和交付文件。",
    state: "running",
    icon: Layers3,
    caption: "需求 · 设计稿 · 办公文件 · 网页与代码",
    chips: [],
    features: [
      { icon: Palette, text: "启用需求空间、Design，编辑需求和设计稿" },
      { icon: FileText, text: "生成 Word、PPT、Excel，直接预览交付文件" },
      { icon: Globe2, text: "结合终端、浏览器和代码托管，开发并验证结果" },
    ],
  },
  {
    id: "team",
    eyebrow: "从会话跟进到任务",
    title: (
      <>
        任务有人接，
        <br />
        成果有人验。
      </>
    ),
    description:
      "可把会话关联到任务，或让管家为项目工作安排独立执行。打开「已安排的工作」跟进进度和待处理事项。",
    state: "thinking",
    icon: Users,
    caption: "任务看板 · 角色分工 · 交接与验收",
    chips: [],
    features: [
      { icon: ListChecks, text: "在任务看板按队列跟进，验收通过后标为完成" },
      { icon: Users, text: "用 @角色 指派工作，或开启角色模式协作与交接" },
    ],
  },
  {
    id: "automation",
    eyebrow: "把例行工作交给计划",
    title: (
      <>
        设好时间，
        <br />
        持续收到成果。
      </>
    ),
    description:
      "日报、巡检和资料整理可以按计划执行。也可以让 Agent 帮你创建定时任务，核对执行内容、时间和权限后再启用。",
    state: "running",
    icon: Clock3,
    caption: "定时任务 · 工作流 · 执行记录",
    chips: [
      { icon: Clock3, label: "每天 09:00" },
      { icon: Workflow, label: "复用工作流" },
      { icon: Bell, label: "查看结果通知" },
    ],
    features: [
      { icon: Clock3, text: "设置运行时间、重复频率与不执行的时段" },
      { icon: Workflow, text: "用工作流复用步骤，用 /goal、/loop 持续推进" },
      { icon: Bell, text: "选择通知渠道，查看执行记录与待审查结果" },
    ],
    note: "计划由电脑上的 Lumo 调度，退出或休眠后不会继续执行。",
  },
  {
    id: "devices",
    eyebrow: "换个设备，接着跟进",
    title: (
      <>
        电脑上执行，
        <br />
        随时跟进进展。
      </>
    ),
    description:
      "在执行电脑的「设置 → 设备与协作」里，用「移动端连接」配对手机，或在「电脑连接与协作」中配对电脑。首次连接需在执行电脑确认。",
    state: "idle",
    icon: Laptop,
    caption: "手机扫码 · 电脑配对 · 原会话继续",
    chips: [
      { icon: Laptop, label: "工作电脑" },
      { icon: Smartphone, label: "手机跟进" },
      { icon: MessageSquare, label: "继续原会话" },
    ],
    features: [
      { icon: Smartphone, text: "手机底部「管家」可交办工作、跟进进度和处理待办" },
      { icon: Laptop, text: "连接其他电脑，继续原会话或分派独立任务" },
      { icon: FileText, text: "项目与执行留在所属电脑，文件不会自动同步" },
    ],
    note: "远程操作需要执行电脑在线并运行 Lumo。",
  },
  {
    id: "import",
    eyebrow: "接入 Agent，带上已有积累",
    title: (
      <>
        熟悉的配置，
        <br />
        之前的工作。
      </>
    ),
    description:
      "在「设置 → Agents」检测、安装并登录本地 Agent，或在「A2A Agent」导入 Agent Card、填写服务地址。也可以在下方导入已有资源与历史会话。",
    state: "completed",
    icon: Check,
    caption: "配置与历史按需导入，已有工作接着做",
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
              跳过引导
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
                    <small>比如，开始一个需求</small>
                    <div>
                      <span>产品梳理</span>
                      <ArrowRight size={13} />
                      <span>开发实现</span>
                      <ArrowRight size={13} />
                      <span>独立复核</span>
                    </div>
                    <p>交接保留来源和产物，检查结果后再确认完成。</p>
                  </div>
                )}
                {data.id === "import" && <AgentImport />}
              </div>
            </div>
          </div>
          <footer className="onboarding-footer">
            <div className="onboarding-steps" role="group" aria-label="引导步骤">
              {steps.map((_, i) => (
                <UiButton
                  key={i}
                  className={i === step ? "active" : ""}
                  aria-label={`第 ${i + 1} 步`}
                  aria-current={i === step ? "step" : undefined}
                  onClick={() => setStep(i)}
                />
              ))}
            </div>
            <div className="onboarding-actions">
              {step > 0 && (
                <UiButton className="secondary" onClick={() => setStep((s) => s - 1)}>
                  <ArrowLeft size={15} />
                  上一步
                </UiButton>
              )}
              <UiButton
                className="primary"
                onClick={() => (lastStep ? onClose() : setStep((s) => s + 1))}
              >
                {lastStep ? "开始使用 Lumo" : step === 0 ? "认识 Lumo" : "继续"}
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
          <div className="mini-user">把这份需求做成可检查的成果</div>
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
              <em>需求说明</em>.md
            </code>
            <code>
              <em>交互设计</em>.design
            </code>
            <code>
              <em>项目提案</em>.docx
            </code>
            <div className="mini-scanline" />
          </div>
          <div className="mini-compose">
            <span>描述下一个想法…</span>
            <ArrowRight size={12} />
          </div>
        </main>
        <section>
          <div>
            <TerminalSquare size={12} />
            终端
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
        查看成果，也检查过程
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
        <span>产品</span>
      </div>
      <div className="team-role role-engineer">
        <Code2 size={21} />
        <span>工程师</span>
      </div>
      <div className="team-role role-designer">
        <Sparkles size={21} />
        <span>设计</span>
      </div>
      <div className="team-role role-tester">
        <Check size={21} />
        <span>测试</span>
      </div>
      <span className="team-context">
        <MessageSquare size={12} />
        按需共享交接与成果
      </span>
    </div>
  );
}
