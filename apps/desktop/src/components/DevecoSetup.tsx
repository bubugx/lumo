import { t as translate } from "../lib/i18n";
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
type LoginPhase = "idle" | "starting" | DevecoLoginProgress | "success";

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
  const canRestart = login === "browserRequested" || login === "browserUnconfirmed";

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

  useEffect(
    () => () => {
      loginAttempt.current++;
    },
    [],
  );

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
      message(
        translate("无法打开华为协议页面", "Could not open the Huawei agreement page."),
        "error",
        { description: errorText(cause) },
      ),
    );
  };

  const openLogin = async () => {
    const attempt = ++loginAttempt.current;
    let settled = false;
    setReopening(canRestart);
    setLogin("starting");
    setLoginError("");
    try {
      await call("deveco_login", {
        agent,
        restart: canRestart,
        onProgress: (progress: DevecoLoginProgress) => {
          if (!settled && attempt === loginAttempt.current) setLogin(progress);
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
    <Modal
      title={translate("DevEco Code 使用设置", "DevecoSetup · DevEco Code setup.")}
      className="deveco-setup"
      onClose={onClose}
    >
      <section className="deveco-account" aria-label={translate("华为账号", "It's an account.")}>
        <div className="deveco-account-intro">
          <AgentMark agent={agent} size={32} />
          <div>
            <h3>{translate("华为账号", "It's an account.")}</h3>
            <p>
              {translate(
                "登录后可使用 DevEco Code 内置模型。",
                "You can use the DevEco Code built-in model after login.",
              )}
            </p>
          </div>
        </div>
        <div className="deveco-setup-actions">
          <Button
            className="primary"
            loading={login === "starting"}
            disabled={consenting}
            onClick={() => void openLogin()}
          >
            {canRestart || (login === "starting" && reopening)
              ? translate("重新发起登录", "DevecoSetup Re-login initiated")
              : translate("登录华为账号", "Login is an account number")}
            {login !== "starting" && <ExternalLink size={14} aria-hidden="true" />}
          </Button>
          {login !== "idle" && (
            <p role="status">
              {login === "starting" &&
                translate("正在启动 DevEco Code 登录…", "Starting DevEco Code login...")}
              {login === "browserRequested" &&
                translate(
                  "请在系统浏览器完成华为账号授权。若页面未打开，可重新发起登录。",
                  "DevecoSetup Please authorize your Huawei account in the system browser. If the page does not open, you can try logging in again.",
                )}
              {login === "browserUnconfirmed" &&
                translate(
                  "DevEco Code 尚未报告浏览器启动。若授权页已打开，可继续授权。",
                  "DevEco Code has not reported browser startup. If the authorization page is already open, continue authorization.",
                )}
              {login === "success" &&
                translate("华为账号已登录。", "The account number is already in place.")}
            </p>
          )}
        </div>
        {loginError && <p role="alert">{loginError}</p>}
      </section>

      <details className="deveco-agreement">
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          {translate("华为 DevEco Code 产品协议", "Chinese DevEco Code Product Agreement")}
        </summary>
        <div className="deveco-agreement-content">
          <p>
            {translate(
              "华为要求首次使用 DevEco Code 时阅读并同意其产品协议。",
              "DevecoSetup Huawei requires you to read and agree to its product agreement when setting up DevEco Code for the first time.",
            )}
          </p>
          {reading && (
            <p role="status">{translate("正在读取产品协议…", "Reading product protocol...")}</p>
          )}
          {agreement && (
            <div className="deveco-setup-actions">
              <Button className="text-button" onClick={() => openAgreementLink(agreement.termsUrl)}>
                {translate("用户协议 ", "User protocol ")}
                <ExternalLink size={13} aria-hidden="true" />
              </Button>
              <Button
                className="text-button"
                onClick={() => openAgreementLink(agreement.privacyUrl)}
              >
                {translate("隐私声明 ", "Declaration of privacy ")}
                <ExternalLink size={13} aria-hidden="true" />
              </Button>
              {agreement.accepted ? (
                <p role="status">{translate("已同意产品协议", "Agreed product agreement")}</p>
              ) : (
                <Button
                  className="secondary"
                  loading={consenting}
                  disabled={login === "starting"}
                  onClick={() => void acceptAgreement()}
                >
                  {translate("同意协议", "Agreed.")}
                </Button>
              )}
            </div>
          )}
          {agreementError && (
            <div className="deveco-setup-actions">
              <p role="alert">{agreementError}</p>
              <Button className="text-button" onClick={refreshAgreement}>
                {translate("重新读取", "Re-read")}
              </Button>
            </div>
          )}
        </div>
      </details>
    </Modal>
  );
}
