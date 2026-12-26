import { t as translate } from "../lib/i18n";
import { useState } from "react";
import { Button } from "@lumo/ui";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { computerReference } from "../lib/computer-identity";
import { Avatar } from "./Avatar";
import { Popover } from "./Popover";

/** A stack groups the actual role assignments of the supplied tasks. */
export function TaskExecutionRoles({
  items,
  label,
  onTask,
}: {
  items: TaskInboxItem[];
  label: string;
  onTask: (item: TaskInboxItem) => void;
}) {
  const catalog = useHub((state) => state.roles);
  const [open, setOpen] = useState(false);
  const groups = new Map<
    string,
    { id: string; name: string; avatar?: string; tasks: TaskInboxItem[] }
  >();
  for (const item of items) {
    const role = item.management?.role;
    if (!role?.id) continue;
    const owner = computerReference(item.id)?.deviceId;
    const key = JSON.stringify([owner, role.id]);
    const existing = groups.get(key);
    if (existing) existing.tasks.push(item);
    else
      groups.set(key, {
        id: key,
        name: role.name,
        avatar: owner ? undefined : catalog.find((entry) => entry.id === role.id)?.avatar,
        tasks: [item],
      });
  }
  const roles = [...groups.values()];
  if (!roles.length) return null;
  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      className="inbox-role-popover"
      trigger={
        <Button
          type="button"
          className="inbox-role-stack"
          aria-label={`${label}：${roles.map((role) => role.name).join("、")}`}
        >
          <span aria-hidden="true" className="inbox-role-avatars">
            {roles.slice(0, 3).map((role) => (
              <Avatar key={role.id} name={role.name} avatar={role.avatar} size={24} />
            ))}
            {roles.length > 3 && <span className="inbox-role-overflow">+{roles.length - 3}</span>}
          </span>
        </Button>
      }
    >
      <strong className="inbox-role-heading">{label}</strong>
      {roles.map((role) => (
        <div className="inbox-role-group" key={role.id}>
          <div>
            <Avatar name={role.name} avatar={role.avatar} size={28} />
            <strong>{role.name}</strong>
          </div>
          {role.tasks.map((item) => (
            <Button
              type="button"
              className="inbox-role-task"
              key={item.id}
              onClick={() => {
                setOpen(false);
                onTask(item);
              }}
            >
              <span>{item.title}</span>
              <small>
                {item.management?.rolePolicy?.startsWith("specified:")
                  ? translate("指定角色", "TaskAutomation specified role")
                  : translate("自动匹配", "TaskAutomation automatic matching")}
                {translate(" · 配置 v", " · Configure v ")}
                {item.management!.role!.version}
              </small>
              <small>{item.management!.role!.reason}</small>
            </Button>
          ))}
        </div>
      ))}
    </Popover>
  );
}
