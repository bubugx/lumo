import { Button as UiButton } from "@lumo/ui";
import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Code2,
  FileText,
  Globe2,
  Layers3,
  MessageSquare,
  Plug,
  Sparkles,
  TerminalSquare,
  Users,
  Wand2,
} from "lucide-react";
import { Companion } from "./Companion";
import { AgentImport } from "./AgentImport";
import type { CompanionState } from "../lib/companion-motion";
const steps = [
  {
    eyebrow: "你好，这里是 Lumo",
    title: (
      <>
        从一个想法，
        <br />
        到一起完成。
      </>
    ),
    description: "把熟悉的 Agent、工具和知识放在一起。少一些切换，多一些专注。",
    state: "idle",
  },
  {
    eyebrow: "一个专注的工作台",
    title: (
      <>
        对话之外，
        <br />
        工作就在手边。
      </>
    ),
    description:
      "在同一个窗口查看变更、使用终端与浏览网页。项目随时添加，也可以从空白开始。",
    state: "running",
  },
  {
    eyebrow: "让 Agent 组成你的团队",
    title: (
      <>
        一个任务，
        <br />
        多一种视角。
      </>
    ),
    description:
      "为 Agent 定义角色，让团队按职责分工、交接与复核。用 @ 指派成员、引用文件，用 / 开始目标或循环任务。",
    state: "thinking",
  },
  {
    eyebrow: "带上你已经熟悉的能力",
    title: (
      <>
        已有配置，
        <br />
        一起搬进来。
      </>
    ),
    description:
      "选择一个已安装的 Agent，把 MCP、Skills、AGENTS.md 和规则导入 Lumo。也可以稍后在工具配置中完成。",
    state: "completed",
  },
] as const;
export function Onboarding({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  const data = steps[step];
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
          className={`onboarding step-${step}`}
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
                className={`onboarding-companion ${step === 1 || step === 2 ? "scene-hidden" : ""}`}
              >
                <Companion
                  status={data.state as CompanionState}
                  interactive={false}
                />
              </div>
              {step === 0 && (
                <div className="welcome-capabilities">
                  <span className="floating-chip chip-one">
                    <MessageSquare size={15} />
                    Agent
                  </span>
                  <span className="floating-chip chip-two">
                    <Plug size={15} />
                    MCP
                  </span>
                  <span className="floating-chip chip-three">
                    <Sparkles size={15} />
                    Skills
                  </span>
                </div>
              )}
              {step === 1 && <WorkbenchScene />}
              {step === 2 && <TeamScene />}
              <div className="onboarding-stage-caption">
                {step === 0 ? (
                  <>
                    <span className="live-dot" />
                    你的 Agent，有一个共同的家。
                  </>
                ) : step === 1 ? (
                  <>
                    <TerminalSquare size={13} />
                    对话 · 变更 · 终端 · 浏览器
                  </>
                ) : step === 2 ? (
                  <>
                    <Users size={13} />
                    熟悉的 Agent，各自擅长，一起思考。
                  </>
                ) : (
                  <>
                    <Check size={13} />
                    本地保存，独立会话，自由选择。
                  </>
                )}
              </div>
            </div>
            <div className="onboarding-content" key={step}>
              <div className="onboarding-copy">
                <span className="onboarding-eyebrow">{data.eyebrow}</span>
                <Dialog.Title className="onboarding-title">
                  {data.title}
                </Dialog.Title>
                <Dialog.Description
                  id="onboarding-description"
                  className="onboarding-description"
                >
                  {data.description}
                </Dialog.Description>
                {step === 0 && (
                  <div className="onboarding-feature-list">
                    <span>
                      <Code2 size={16} />
                      接入你已安装的 Agent CLI
                    </span>
                    <span>
                      <Layers3 size={16} />
                      统一配置模型与资源
                    </span>
                    <span>
                      <Sparkles size={16} />
                      让桌面伙伴陪你关注进展
                    </span>
                  </div>
                )}
                {step === 1 && (
                  <div className="onboarding-feature-list">
                    <span>
                      <FileText size={16} />
                      执行过程随时展开，结果清晰呈现
                    </span>
                    <span>
                      <Globe2 size={16} />
                      网页节点也能成为任务上下文
                    </span>
                    <span>
                      <TerminalSquare size={16} />
                      工具面板可以收起、展开和调宽
                    </span>
                  </div>
                )}
                {step === 2 && (
                  <div className="team-example">
                    <small>比如，开始一个需求</small>
                    <div>
                      <span>产品梳理</span>
                      <ArrowRight size={13} />
                      <span>开发实现</span>
                      <ArrowRight size={13} />
                      <span>测试检查</span>
                    </div>
                    <p>
                      为角色指定身份、Agent、模型和头像，建立适合你的协作方式。
                    </p>
                  </div>
                )}
                {step === 3 && <AgentImport />}
              </div>
            </div>
          </div>
          <footer className="onboarding-footer">
            <div
              className="onboarding-steps"
              role="group"
              aria-label="引导步骤"
            >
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
                <UiButton
                  className="secondary"
                  onClick={() => setStep((s) => s - 1)}
                >
                  <ArrowLeft size={15} />
                  上一步
                </UiButton>
              )}
              <UiButton
                className="primary"
                onClick={() => (step === 3 ? onClose() : setStep((s) => s + 1))}
              >
                {step === 3
                  ? "开始使用 Lumo"
                  : step === 0
                    ? "认识 Lumo"
                    : "继续"}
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
          <div className="mini-user">让这个想法成为现实</div>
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
              <em>function</em> createSomething() {"{"}
            </code>
            <code>
              {" "}
              <em>return</em> aNewPossibility
            </code>
            <code>{"}"}</code>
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
        把过程看清楚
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
          <animateMotion
            dur="4s"
            repeatCount="indefinite"
            path="M90 65L210 160L335 80"
          />
        </circle>
        <circle className="team-orbit-dot second" r="4">
          <animateMotion
            dur="5s"
            repeatCount="indefinite"
            path="M320 265L210 160L95 255"
          />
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
        共享对话上下文
      </span>
    </div>
  );
}
