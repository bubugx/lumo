import { Sparkles } from "lucide-react";
import { Auth, Brand } from "@lumo/web-shared";
import type { ComponentProps } from "react";
import mascot from "./assets/lumo-mascot.webp";
import "./admin-login.less";

export function AdminLogin({
  onLogin,
  notice,
}: Pick<ComponentProps<typeof Auth>, "onLogin" | "notice">) {
  return (
    <main className="admin-login">
      <div className="admin-login-illustration">
        <Brand admin />
        <div className="admin-login-art" aria-hidden="true">
          <Sparkles className="admin-login-sparkles" size={34} strokeWidth={1.3} />
          <img src={mascot} alt="" width={900} height={900} />
        </div>
        <p className="admin-login-caption">属于你的 Agent 工作台</p>
      </div>
      <div className="admin-login-form">
        <Auth admin showBrand={false} onLogin={onLogin} notice={notice} />
      </div>
    </main>
  );
}
