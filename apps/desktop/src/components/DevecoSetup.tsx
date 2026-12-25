import { Button, message } from "@lumo/ui";
import { ChevronRight, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { invalidateModelCatalogs } from "../lib/agent-models";
import { call, errorText, type DevecoLoginProgress } from "../lib/bridge";
import type { Agent } from "../lib/types";
import { AgentMark } from "./AgentMark";
import { Modal } from "./Modal";
import "../deveco-setup.less";

type Agreement = { termsUrl: string; privacyUrl: string; version: string; accepted?: boolean };
type LoginPhase = "idle" | "opening" | "waiting" | "requested" | "success";

export function DevecoSetup({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [agreement, setAgreement] = useState<Agreement>();
  const [agreementRequest, setAgreementRequest] = useState(0);
  const [reading, setReading] = useState(true);
  const [consenting, setConsenting] = useState(false);
  const [agreementError, setAgreementError] = useState("");
  const [login, setLogin] = useState<LoginPhase>("idle");
  const [loginError, setLoginError] = useState("");
  const [reopening, setReopening] = useState(false);
  const loginAttempt = useRef(0);

  useEffect(() => {
    let active = true;
    void call<Agreement>("deveco_agreement", { agent })
      .then((value) => {
        if (active) setAgreement(value);
      })
      .catch((cause) => {
        if (active) setAgreementError(errorText(cause));
      })
      .finally(() => {
        if (active) setReading(false);
      });
    return () => {
      active = false;
    };
  }, [agent, agreementRequest]);

  const refreshAgreement = () => {
    setAgreement(undefined);
    setAgreementError("");
    setReading(true);
    setAgreementRequest((request) => request + 1);
  };

  const acceptAgreement = async () => {
    if (!agreement) return;
    setConsenting(true);
    setAgreementError("");
    try {
      const updated = await call<Agreement>("deveco_agreement", { agent, reviewed: agreement });
      setAgreement({ ...updated, accepted: true });
      invalidateModelCatalogs();
    } catch (cause) {
      setAgreementError(errorText(cause));
    } finally {
      setConsenting(false);
    }
  };

  const openAgreementLink = (url: string) => {
    void call("browser_external", { url }).catch((cause) =>
      message("无法打开华为协议页面", "error", { description: errorText(cause) }),
    );
  };

  const openLogin = async () => {
    const attempt = ++loginAttempt.current;
    let settled = false;
    setReopening(login === "waiting" || login === "requested");
    setLogin("opening");
    setLoginError("");
    try {
      await call("deveco_login", {
        agent,
        onProgress: (progress: DevecoLoginProgress) => {
          if (settled || attempt !== loginAttempt.current) return;
          setLogin(progress === "browserOpened" ? "waiting" : "requested");
        },
      });
      if (attempt === loginAttempt.current) setLogin("success");
      invalidateModelCatalogs();
    } catch (cause) {
      if (attempt !== loginAttempt.current) return;
      setLogin("idle");
      setLoginError(errorText(cause));
    } finally {
      settled = true;
    }
  };

  return (
    <Modal title="DevEco Code 使用设置" className="deveco-setup" onClose={onClose}>
      <section className="deveco-account" aria-label="华为账号">
        <div className="deveco-account-intro">
          <AgentMark agent={agent} size={32} />
          <div>
            <h3>华为账号</h3>
            <p>登录后可使用 DevEco Code 内置模型。</p>
          </div>
        </div>
        <div className="deveco-setup-actions">
          <Button
            className="primary"
            loading={login === "opening"}
            disabled={consenting}
            onClick={() => void openLogin()}
          >
            {login === "waiting" || login === "requested" || (login === "opening" && reopening)
              ? "重新打开浏览器"
              : "登录华为账号"}
            {login !== "opening" && <ExternalLink size={14} aria-hidden="true" />}
          </Button>
          {login !== "idle" && (
            <p role="status">
              {login === "opening" && "正在打开浏览器…"}
              {login === "waiting" && "请在浏览器完成华为账号授权。"}
              {login === "requested" && "已请求打开默认浏览器。若页面未打开，可重试。"}
              {login === "success" && "华为账号已登录。"}
            </p>
          )}
        </div>
        {loginError && <p role="alert">{loginError}</p>}
      </section>

      <details className="deveco-agreement">
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          华为 DevEco Code 产品协议
        </summary>
        <div className="deveco-agreement-content">
          <p>华为要求首次使用 DevEco Code 时阅读并同意其产品协议。</p>
          {reading && <p role="status">正在读取产品协议…</p>}
          {agreement && (
            <div className="deveco-setup-actions">
              <Button className="text-button" onClick={() => openAgreementLink(agreement.termsUrl)}>
                用户协议 <ExternalLink size={13} aria-hidden="true" />
              </Button>
              <Button
                className="text-button"
                onClick={() => openAgreementLink(agreement.privacyUrl)}
              >
                隐私声明 <ExternalLink size={13} aria-hidden="true" />
              </Button>
              {agreement.accepted ? (
                <p role="status">已同意产品协议</p>
              ) : (
                <Button
                  className="secondary"
                  loading={consenting}
                  disabled={login === "opening"}
                  onClick={() => void acceptAgreement()}
                >
                  同意协议
                </Button>
              )}
            </div>
          )}
          {agreementError && (
            <div className="deveco-setup-actions">
              <p role="alert">{agreementError}</p>
              <Button className="text-button" onClick={refreshAgreement}>
                重新读取
              </Button>
            </div>
          )}
        </div>
      </details>
    </Modal>
  );
}
