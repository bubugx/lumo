import type { Locale } from "@lumo/i18n";

const errors: Record<string, string> = {
  "无法连接服务，请检查网络后重试。":
    "Couldn’t reach the service. Check your connection and try again.",
  "请求失败，请稍后重试。": "The request failed. Try again in a moment.",
  "登录已过期，请重新登录。": "Your session has expired. Sign in again.",
  请先登录插件管理账户: "Sign in with your publisher account first.",
  邮箱或密码不正确: "The email address or password is incorrect.",
  邮箱格式不正确: "Enter a valid email address.",
  邮箱已注册: "An account already uses this email address.",
  昵称格式不正确: "Enter a display name of 1 to 50 characters.",
  "两次输入的密码不一致。": "The passwords don’t match.",
  "复制失败，请手动复制发布者 ID。": "Copy failed. Select and copy the publisher ID manually.",
  请求来源不被允许: "This site isn’t allowed to submit requests to the service.",
  缺少请求校验标识: "The service couldn’t verify the request.",
  "npm 包名格式不正确": "Enter a valid npm package name.",
  版本格式不正确: "Enter a valid version.",
  "请输入正确的 npm 包名和具体版本号": "Enter a valid npm package name and an exact version.",
  "无法读取 npm 包，请先将这个版本发布到公开的 npm 仓库":
    "The npm package couldn’t be read. Publish this version to the public npm registry first.",
  "npm 包元数据超过 256 KB": "The npm package metadata exceeds 256 KB.",
  "npm 包元数据不是有效 JSON": "The npm package metadata isn’t valid JSON.",
  "npm 包所有权校验失败：请在 package.json 的 lumo.publisherId 填写当前发布者 ID 并发布新版本":
    "Package ownership couldn’t be verified. Set lumo.publisherId in package.json to the current publisher ID and publish a new version.",
  "package.json 的 lumo.manifest 无效或版本不一致":
    "The lumo.manifest in package.json is invalid or its version doesn’t match.",
  包含不支持的插件权限: "The plugin requests unsupported permissions.",
  "安装包地址必须来自 npm 官方仓库": "The package URL must point to the official npm registry.",
  "npm 包需要 SHA-512 integrity": "The npm package must have a SHA-512 integrity value.",
  "插件 ID 或包名已被其他发布记录占用":
    "That plugin ID or package name belongs to another publication.",
  "该版本已经提交，版本不可覆盖": "This version has already been submitted. Submit a new version.",
  "无法下载 npm 安装包": "The npm package couldn’t be downloaded.",
  "插件安装包超过 12 MB": "The plugin package exceeds 12 MB.",
  "npm 安装包完整性校验失败": "The npm package failed its integrity check.",
  "插件包包含无效路径、重复条目、链接或超大文件":
    "The plugin package contains invalid paths, duplicate entries, links, or files that exceed the size limit.",
  插件清单过大: "The plugin manifest exceeds the size limit.",
  "插件清单不是有效 JSON": "The plugin manifest isn’t valid JSON.",
  "npm 元数据与包内 lumo.plugin.json 必须完全一致":
    "The npm metadata must exactly match the packaged lumo.plugin.json.",
  "协作办公室已停止提供，不再接受发布":
    "Collaboration Office has been retired and can no longer be published.",
  "插件 API 版本或外部运行环境无效": "The plugin API version or external runtime is invalid.",
  插件图标格式无效: "The plugin icon format is invalid.",
  "插件需要 entry 或 panel": "The plugin must declare entry or panel.",
  "contributes 必须是对象": "The contributes field must be an object.",
};

export function publisherError(message: string, locale: Locale): string {
  if (!message || locale === "zh-CN") return message;
  if (Object.hasOwn(errors, message)) return errors[message];

  const entries = /^插件包超过 (\d+) 个条目$/.exec(message);
  if (entries) return `The plugin package contains more than ${entries[1]} entries.`;
  const field = /^插件缺少有效的 ([a-zA-Z]+) 文件或超过大小限制$/.exec(message);
  if (field) return `The ${field[1]} file is missing, invalid, or exceeds the size limit.`;
  const surface = /^无效的 ([a-zA-Z]+) 入口$/.exec(message);
  if (surface) return `The ${surface[1]} entry is invalid.`;
  return /\p{Script=Han}/u.test(message) ? "The request failed. Try again in a moment." : message;
}
