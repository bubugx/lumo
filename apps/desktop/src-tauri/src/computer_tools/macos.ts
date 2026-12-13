// Fixed AppKit driver only: no agent script evaluation, no System Events round trips.
ObjC.import("AppKit");
function run(argv: string[]) {
  const request = JSON.parse(argv[0]);
  const apps: MacApplication[] = ObjC.unwrap(
    $.NSWorkspace.sharedWorkspace.runningApplications,
  ).filter((a) => Number(a.activationPolicy) === 0);
  const describe = (a) => ({
    pid: Number(a.processIdentifier),
    bundleId: ObjC.unwrap(a.bundleIdentifier) || "",
    name: ObjC.unwrap(a.localizedName) || "",
    active: !!a.active,
  });
  if (request.action === "list") return JSON.stringify({ apps: apps.map(describe) });
  const app = apps.find((a) => ObjC.unwrap(a.bundleIdentifier) === request.bundleId);
  if (!app) throw Error("目标应用未运行，请先打开该应用，然后重新获取应用列表");
  if (request.pid && request.pid !== Number(app.processIdentifier))
    throw Error("应用已重新启动，请重新读取界面");
  if (["activate", "click", "fill", "key"].includes(request.action) && !app.activateWithOptions(2))
    throw Error("应用无法切换到前台");
  return JSON.stringify({ activated: request.action === "activate", app: describe(app) });
}
