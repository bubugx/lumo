import { agentLogoFile } from "@lumo/protocol/agent-brand";
import {
  shareMaskToken,
  shareRoleLabels,
  type ShareContent,
  type ShareMessage,
} from "@lumo/protocol/conversation-share";

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (value: string) => value.replace(/[&<>"']/g, (char) => entities[char]);
const messageText = (value: string) =>
  value.split(shareMaskToken).map(html).join(`<mark class="share-mask">${shareMaskToken}</mark>`);

function messageHeading({ role, agent }: ShareMessage) {
  const label = shareRoleLabels[role];
  if (role !== "assistant" || !agent) return html(label);
  const name = agent.name.trim() || label;
  const logo = agentLogoFile(agent.logo);
  const icon = logo
    ? `<img class="agent-logo" src="/share/agent-logos/${logo}" alt="" width="16" height="16">`
    : `<span class="agent-initial" aria-hidden="true">${html(Array.from(name)[0])}</span>`;
  return `${icon}<span class="agent-name">${html(name)}</span>`;
}

export function sharePage(share?: ShareContent & { expiresAt: number }): string {
  const title = share?.title ?? "分享链接不可用";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>${html(title)} · Lumo</title>
<style>
:root{color-scheme:light dark;--paper:#fff;--text:#272727;--muted:#666;--line:#e7e7e7;--bubble:#f0f0f0;--mask:#ddd}
@media(prefers-color-scheme:dark){:root{--paper:#202020;--text:#eee;--muted:#bbb;--line:#3c3c3c;--bubble:#303030;--mask:#444}}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--text);font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;line-break:strict}
.wrap{width:min(calc(100% - 48px),800px);margin-inline:auto}
.bar{border-block-end:1px solid var(--line)}
.bar .wrap{display:flex;align-items:center;gap:12px;min-height:52px}
.brand{font-size:17px;font-weight:650}
.muted{color:var(--muted);font-size:13px}
main{padding:32px 0 48px}
h1{font-size:clamp(23px,4vw,32px);font-weight:650;line-height:1.35;margin:0 0 8px;overflow-wrap:anywhere}
.meta{display:flex;flex-wrap:wrap;gap:4px 16px;margin:0;font-variant-numeric:tabular-nums}
.thread{display:flex;flex-direction:column;gap:24px;margin-block-start:24px;padding-block-start:24px;border-top:1px solid var(--line)}
article{width:fit-content;min-width:0;max-width:88%}
article[data-role="user"]{align-self:flex-end;max-width:76%}
article[data-role="user"] h2{justify-content:flex-end}
article[data-role="user"] .body{background:var(--bubble);padding:8px 12px;border-radius:12px 12px 4px 12px}
h2{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:var(--muted);margin:0 0 4px}
.agent-logo,.agent-initial{width:16px;height:16px;flex:none;border-radius:3px}
.agent-logo{object-fit:contain}
.agent-initial{display:grid;place-items:center;background:var(--bubble);font-size:10px;line-height:1}
.agent-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.body{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}
.share-mask{padding:0 3px;border-radius:3px;color:var(--text);background:var(--mask);white-space:nowrap}
.missing{min-height:min(65vh,560px);display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
.status{font-size:clamp(40px,8vw,64px);font-weight:650;line-height:1.1;margin:0 0 12px}
.missing p:last-child{margin:0;color:var(--muted)}
@media(max-width:540px){.wrap{width:calc(100% - 32px)}main{padding-top:24px}.thread{gap:20px}article[data-role="user"]{max-width:84%}}
</style>
</head>
<body>
<header class="bar"><div class="wrap"><span class="brand">Lumo</span><span class="muted">会话分享</span></div></header>
${
  share
    ? `<main class="wrap">
<h1>${html(share.title)}</h1>
<p class="meta muted"><span>${share.messages.length} 条消息</span><span>链接有效期至 <time datetime="${new Date(share.expiresAt).toISOString()}">${new Date(share.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC</time></span></p>
<section class="thread" aria-label="已分享消息">${share.messages.map((message) => `<article data-role="${message.role}"><h2>${messageHeading(message)}</h2><div class="body" dir="auto">${messageText(message.text)}</div></article>`).join("\n")}</section>
</main>`
    : `<main class="wrap missing"><p class="status">404</p><h1>${title}</h1><p>链接可能已过期、关闭或删除。可以请分享者发送新链接。</p></main>`
}
</body>
</html>`;
}
