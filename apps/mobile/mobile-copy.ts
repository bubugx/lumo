import { createLocaleStore, getBrowserLanguage, translate } from "@lumo/i18n";
import type { SavedDevice } from "@lumo/protocol/remote-types";

export const mobileLanguageStorageKey = "lumo.mobile.language";

let readSystemLanguage: () => string | undefined = getBrowserLanguage;

function readBrowserPreference() {
  try {
    return typeof window === "undefined"
      ? undefined
      : window.localStorage.getItem(mobileLanguageStorageKey);
  } catch {
    return undefined;
  }
}

export const mobileLanguage = createLocaleStore({
  readPreference: readBrowserPreference,
  getSystemLanguage: () => readSystemLanguage(),
});

export function configureDeviceLanguageSource(readLanguage: () => string | undefined) {
  readSystemLanguage = readLanguage;
  mobileLanguage.refreshSystemLanguage();
}

export function localize(chinese: string, english: string, ...values: unknown[]): string {
  const message = translate(mobileLanguage.getLocale(), chinese, english);
  if (!values.length) return message;
  return message.replace(/\{(\d+)\}/g, (_, index: string) =>
    String(values[Number(index) - 1] ?? ""),
  );
}

export function mobileDeviceLabel(device: SavedDevice | undefined) {
  if (!device) return localize("电脑", "Computer");
  const fallback = !device.customName && !device.computerId && /^电脑 (\d+)$/.exec(device.name);
  return fallback ? localize("电脑 {1}", "Computer {1}", fallback[1]) : device.name;
}

// The peer and older saved connection states can supply these legacy Chinese messages.
const connectionMessages: Readonly<Record<string, string>> = {
  "协助配对邀请已过期，请在手机上重新生成":
    "The invitation expired. Create a new one on your phone.",
  协助配对已取消: "Assisted pairing canceled.",
  协助配对邀请已过期: "The pairing invitation expired.",
  请在已授权的手机上核对本机指纹并批准:
    "Verify this computer's fingerprint on an authorized phone and approve it.",
  手机拒绝了此电脑的配对申请: "The phone rejected this computer's pairing request.",
  获准连接身份不匹配: "The approved connection identity did not match.",
  "无法验证手机批准的连接，请重新生成邀请":
    "The connection approved on the phone could not be verified. Create a new invitation.",
  "无法连接邀请服务，请检查网络后重新生成邀请":
    "Could not reach the invitation service. Check the network and create a new invitation.",
  "邀请连接已结束，请在手机上重新生成":
    "The invitation connection ended. Create a new invitation on your phone.",
  "本次连接已断开，请重新连接后核对原操作":
    "Disconnected. Reconnect and check the status of the previous action.",
  "连接已暂停，请返回前台后核对原操作":
    "The connection is paused. Return to the app and check the status of the previous action.",
  "无法恢复配对，请重新添加设备。": "The pairing could not be restored. Add the device again.",
  请先配对电脑: "Pair a computer first.",
  连接已重置: "The connection was reset.",
  "桌面暂时离线，等待重新连接。": "Computer offline. Waiting to reconnect.",
  "桌面暂时离线，草稿可在重连后重试":
    "The computer is offline. Retry sending the draft after reconnecting.",
  "远程权限已变化，请重新读取。": "Remote permissions changed. Reload the content.",
  桌面拒绝了这次连接: "The computer rejected this connection.",
  "电脑授权已失效，请重新授权后核对原操作。":
    "Authorization expired. Authorize the computer again and check the previous action.",
  "无法验证消息，请检查设备时间或重新配对。":
    "The message could not be verified. Check the device clock or pair again.",
  "无法连接服务，请检查网络与服务地址。":
    "Could not reach the service. Check the network and service address.",
  "电脑授权已失效或连接已被接管，请核对连接。":
    "Authorization expired or the connection was replaced. Check the connection.",
  桌面连接已断开: "The computer disconnected.",
  "连接已在另一个窗口打开。": "The connection is open in another window.",
  "配对已解除或失效，请扫描电脑端的新二维码。":
    "The pairing was revoked or expired. Scan a new QR code from the computer.",
  "网络暂时断开，正在自动恢复连接…": "Network unavailable. Reconnecting automatically…",
  "桌面连接中断，正在自动重连…": "Computer disconnected. Reconnecting automatically…",
  "桌面连接中断，请在重连后重试": "The computer disconnected. Reconnect and try again.",
  "连接已暂停，请返回前台后重试": "The connection is paused. Return to the app and try again.",
  桌面连接不可用: "The computer connection is unavailable.",
  "电脑响应超时，请重试": "The computer took too long to respond. Try again.",
  "电脑授权已失效，请重新授权": "Authorization expired. Authorize the computer again.",
  配对已解除: "The pairing was revoked.",
  "操作设备已切换，请重新读取": "The active device changed. Reload the content.",
  "连接已被接管，请核对连接": "The connection was replaced. Check the connection.",
  "等待电脑恢复连接超时，请稍后重试": "The computer took too long to reconnect. Try again later.",
  请等待桌面确认连接: "Wait for the computer to confirm the connection.",
  "无法读取设备列表，请重试。": "Could not load the device list. Try again.",
  "最多保存 20 台电脑，请先移除不再使用的设备":
    "You can save up to 20 computers. Remove a device you no longer use.",
  请先通过配对串或扫码添加电脑: "Add a computer using a pairing code or QR code first.",
  设备不存在: "The device could not be found.",
  "设备名称需为 1–60 个字符": "The device name must be 1–60 characters.",
  配对记录不存在: "The pairing record could not be found.",
  中继未确认: "The relay has yet to confirm the action.",
  "已断开连接，但中继未确认永久解除。请联网重试或在被控电脑上解除配对。":
    "Disconnected, but the relay has yet to confirm revocation. Reconnect to the internet and retry, or revoke pairing on the computer.",
  电脑返回的会话无效: "The computer returned an invalid conversation.",
  "电脑返回的历史消息无效，请重新同步会话。":
    "The computer returned invalid message history. Resync the conversation.",
  请先选择电脑: "Choose a computer first.",
  "操作设备已切换，请在当前设备重试": "The active device changed. Try again on the current device.",
  "配对串格式不正确，请重新复制": "The pairing code is invalid. Copy it again.",
  "配对串版本不支持或内容已损坏，请重新生成":
    "The pairing code is unsupported or damaged. Generate a new code.",
  "配对串已损坏，请重新复制": "The pairing code is damaged. Copy it again.",
  "请粘贴 Lumo 电脑端生成的完整配对串":
    "Paste the complete pairing code generated by Lumo on your computer.",
  "请使用 Lumo 电脑端生成的配对串或手机扫码":
    "Use a pairing code generated by Lumo on your computer or scan its QR code.",
  "配对信息已损坏，请重新复制": "The pairing information is damaged. Copy it again.",
  "远程桌面已关闭，请重新连接": "The remote desktop closed. Reconnect to continue.",
  当前远程连接已变化: "The remote connection changed.",
  桌面画面暂时无法更新: "The desktop image could not be updated.",
  "电脑正在处理较多请求，请稍后核对原操作":
    "The computer is busy. Check the previous action again shortly.",
  电脑已锁定或不在当前登录桌面: "The computer is locked or is outside the current desktop session.",
};

export function connectionMessage(message: string | undefined) {
  if (!message) return "";
  const key = message.replace(/^(?:RemoteConnectionError|Error):\s*/, "");
  return Object.hasOwn(connectionMessages, key) ? localize(key, connectionMessages[key]) : message;
}
