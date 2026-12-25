import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useState } from "react";
import { invalidateModelCatalogs } from "../lib/agent-models";
import { call, errorText } from "../lib/bridge";
import type { Agent } from "../lib/types";
import { Modal } from "./Modal";
import "../provider-accounts.less";

type Agreement = { termsUrl: string; privacyUrl: string; version: string };

export function DevecoSetup({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [agreement, setAgreement] = useState<Agreement>();
  const [reading, setReading] = useState(true);
  const [agreementError, setAgreementError] = useState("");
  const [pending, setPending] = useState<"consent" | "login">();
  const [confirmed, setConfirmed] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);
  const [error, setError] = useState("");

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
  }, [agent]);

  const submit = async (action: "consent" | "login") => {
    setPending(action);
    setError("");
    try {
      if (action === "consent") {
        await call("deveco_agreement", { agent, reviewed: agreement });
        setConfirmed(true);
      } else {
        setLoggedIn(false);
        await call("deveco_login", { agent });
        setLoggedIn(true);
      }
      invalidateModelCatalogs();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(undefined);
    }
  };

  return (
    <Modal title="DevEco Code 使用设置" onClose={onClose}>
      <section className="provider-accounts" aria-label="产品协议与登录">
        <p className="form-hint">首次使用请阅读并同意 DevEco Code 的产品协议。</p>
        <div className="provider-account-actions">
          {agreement && (
            <>
              {[
                ["用户协议", agreement.termsUrl],
                ["隐私声明", agreement.privacyUrl],
              ].map(([label, url]) => (
                <UiButton
                  key={label}
                  className="text-button"
                  onClick={() =>
                    void call("browser_external", { url }).catch((cause) =>
                      setError(errorText(cause)),
                    )
                  }
                >
                  {label}
                </UiButton>
              ))}
              <UiButton
                className="secondary"
                disabled={!!pending || confirmed}
                loading={pending === "consent"}
                onClick={() => void submit("consent")}
              >
                同意协议
              </UiButton>
            </>
          )}
          {reading && <span role="status">正在读取产品协议…</span>}
          {confirmed && <span role="status">已同意产品协议</span>}
        </div>
        {agreementError && <MessageFeedback>{agreementError}</MessageFeedback>}
        <p className="form-hint">使用 DevEco Code 内置模型需要登录华为账号。</p>
        <div className="provider-account-actions">
          <UiButton
            className="primary"
            disabled={!!pending}
            loading={pending === "login"}
            onClick={() => void submit("login")}
          >
            登录华为账号
          </UiButton>
          {pending === "login" && <span role="status">请在浏览器完成授权</span>}
          {loggedIn && <span role="status">华为账号登录成功</span>}
        </div>
        {error && <MessageFeedback>{error}</MessageFeedback>}
      </section>
    </Modal>
  );
}
