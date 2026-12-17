export type VoiceSettingsSection = "dictation" | "microphone" | "speech";
export function voiceHelp(error: string, mac = /Mac/.test(navigator.platform)) {
  if (/Siri and Dictation are disabled|听写.*(?:关闭|启用)|启用听写/i.test(error))
    return {
      title: "系统听写尚未开启",
      description: mac
        ? "在「系统设置 → 键盘 → 听写」中打开听写，然后返回点击麦克风重试。已输入的文字会保留。"
        : "在「系统设置 → 时间和语言 → 语音」中启用语音服务，然后返回重试。",
      label: "打开听写设置",
      section: "dictation" as const,
    };
  if (/麦克风.*(?:权限|允许|许可)|microphone.*(?:denied|permission)|not-allowed/i.test(error))
    return {
      title: "需要允许使用麦克风",
      description: mac
        ? "在「隐私与安全性 → 麦克风」中允许 Lumo，然后返回重试。首次使用时，请在系统弹窗中选择允许。"
        : "在系统的麦克风隐私设置中允许 Lumo 或桌面应用访问麦克风，然后返回重试。",
      label: "打开麦克风设置",
      section: "microphone" as const,
    };
  if (/语音识别.*(?:允许|权限)|隐私.*语音识别|speech.*(?:denied|permission)/i.test(error))
    return {
      title: "需要允许语音识别",
      description: mac
        ? "在「隐私与安全性 → 语音识别」中允许 Lumo，然后返回重试。系统已拒绝的权限需要在设置中手动开启。"
        : "打开系统语音设置，允许语音识别并安装所选语言的语音功能，然后重试。",
      label: "打开语音识别设置",
      section: "speech" as const,
    };
  return undefined;
}
