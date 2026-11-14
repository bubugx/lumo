import { MessageNotice } from "@lumo/ui";
import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useState, useEffect, useRef, useId, useCallback } from "react";
import { createPortal } from "react-dom";

import { api } from "./api.mjs";
export { API, api, ApiError } from "./api.mjs";

export function useAccount({ admin = false } = {}) {
  const [user, setUser] = useState(null);
  const [state, setState] = useState("loading");
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setState("loading");
    setError("");
    try {
      const data = await api("/v1/auth/me");
      if (admin && data.user.role !== "admin") {
        setUser(null);
        setState("signed-out");
        setError("当前账户没有管理员权限，请使用管理员账户登录。");
      } else {
        setUser(data.user);
        setState("ready");
      }
    } catch (e) {
      setUser(null);
      setState(e.status === 401 ? "signed-out" : "error");
      if (e.status !== 401) setError(e.message);
    }
  }, [admin]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const onLogin = (next) => {
    setUser(next);
    setState("ready");
    setError("");
  };
  const request = async (path, options) => {
    try {
      return await api(path, options);
    } catch (e) {
      if (e.status === 401 || (admin && e.status === 403)) {
        setUser(null);
        setState("signed-out");
        setError(
          e.status === 401
            ? "登录已过期，请重新登录。"
            : "当前账户没有管理员权限。",
        );
      }
      throw e;
    }
  };
  const logout = async () => {
    await request("/v1/auth/logout", { method: "POST" });
    setUser(null);
    setState("signed-out");
    setError("");
  };
  return { user, state, error, refresh, onLogin, request, logout };
}
export function Brand({ admin = false }) {
  return (
    <div className="brand-word">
      <svg
        className="brand-symbol"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <path d="m15 4 5 5M4 20l-1-1a1 1 0 0 1 0-1L16 5a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L7 22a1 1 0 0 1-1 0Z" />
        <path d="M5 2v6M2 5h6M19 15v6M16 18h6" />
      </svg>
      Lumo{!admin && <span>开发者</span>}
    </div>
  );
}
export function Modal({
  title,
  children,
  onClose,
  busy = false,
  className = "",
}) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current.showModal();
    return () => {
      ref.current?.close();
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`lumo-dialog ${className}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section className="dialog-content">
        <header className="dialog-heading">
          <h2 id={titleId}>{title}</h2>
          <UiButton
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label="关闭弹窗"
            onClick={onClose}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </UiButton>
        </header>
        {children}
      </section>
    </dialog>,
    document.body,
  );
}
export function Auth({ onLogin, admin = false, notice = "" }) {
  const [register, setRegister] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  return (
    <div className="auth-card">
      <Brand admin={admin} />
      <h1>
        {register ? "创建发布者账户" : admin ? "登录管理中心" : "欢迎回来"}
      </h1>
      <p>
        {admin
          ? "使用管理员账户审核插件，查看匿名聚合统计。"
          : "浏览与使用 Lumo 无需登录。登录后可以发布和管理插件。"}
      </p>
      {notice && (
        <MessageNotice content={notice} onClose={() => {}} />
      )}
      <form
        key={register ? "register" : "login"}
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          const body = Object.fromEntries(new FormData(e.currentTarget));
          if (register && body.password !== body.confirm) {
            setError("两次输入的密码不一致。");
            return;
          }
          delete body.confirm;
          if (body.name !== undefined) body.name = body.name.trim();
          body.email = body.email.trim();
          setBusy(true);
          try {
            const data = await api(
              "/v1/auth/" +
                (register ? "register" : admin ? "admin/login" : "login"),
              { method: "POST", body: JSON.stringify(body) },
            );
            onLogin(data.user);
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy}>
          {register && (
            <label>
              昵称
              <UiInput
                name="name"
                required
                maxLength={50}
                autoComplete="nickname"
              />
            </label>
          )}
          <label>
            {admin ? "管理员账号" : "邮箱"}
            <UiInput
              name="email"
              type={admin ? "text" : "email"}
              required
              maxLength={200}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
          <label>
            密码
            <div className="password-field">
              <UiInput
                name="password"
                type={visible ? "text" : "password"}
                required
                minLength={10}
                maxLength={128}
                autoComplete={register ? "new-password" : "current-password"}
                aria-describedby={register ? "password-hint" : undefined}
              />
              <UiButton
                type="button"
                onClick={() => setVisible(!visible)}
                aria-label={visible ? "隐藏密码" : "显示密码"}
              >
                {visible ? "隐藏" : "显示"}
              </UiButton>
            </div>
          </label>
          {register && (
            <>
              <small id="password-hint" className="muted">
                至少 10 个字符，建议使用独立密码。
              </small>
              <label>
                确认密码
                <UiInput
                  name="confirm"
                  type={visible ? "text" : "password"}
                  required
                  minLength={10}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
            </>
          )}
          {error && (
            <MessageFeedback>{error}</MessageFeedback>
          )}
          <UiButton className="button primary auth-submit" disabled={busy}>
            {busy ? "正在连接…" : register ? "创建账户并登录" : "登录"}
          </UiButton>
        </fieldset>
      </form>
      {!admin && (
        <UiButton
          className="text-link"
          disabled={busy}
          onClick={() => {
            setRegister(!register);
            setError("");
            setVisible(false);
          }}
        >
          {register ? "已有账户，去登录" : "还没有账户？注册发布者"}
        </UiButton>
      )}
    </div>
  );
}
