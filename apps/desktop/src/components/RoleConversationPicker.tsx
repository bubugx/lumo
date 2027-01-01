import { useRef, useState } from "react";
import { Button } from "@lumo/ui";
import { useShallow } from "zustand/react/shallow";
import { errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { canStartLaunch } from "../lib/launch-selection";
import { inspectRoleAssignment } from "../lib/role-mode";
import { openRoleConversation, recentRoleConversation } from "../lib/role-record-actions";
import { useHub } from "../lib/store";
import { Modal } from "./Modal";
import { Select } from "./Select";

export function RoleConversationPicker({
  projectId,
  onClose,
  onOpened,
}: {
  projectId?: string;
  onClose: () => void;
  onOpened?: () => void;
}) {
  const state = useHub(
    useShallow(
      ({
        roles,
        workspaces,
        agents,
        detections,
        profiles,
        providerInstances,
        sessions,
        roleRecords,
      }) => ({
        roles,
        workspaces,
        agents,
        detections,
        profiles,
        providerInstances,
        sessions,
        roleRecords,
      }),
    ),
  );
  const roles = state.roles.filter((role) => !role.archivedAt);
  const projects = state.workspaces.filter((project) => !project.hidden);
  const [roleId, setRoleId] = useState(roles.length === 1 ? roles[0].id : "");
  const [project, setProject] = useState(() =>
    projects.some((entry) => entry.id === projectId) ? projectId! : "",
  );
  const role = roles.find((entry) => entry.id === roleId);
  const readiness = role && inspectRoleAssignment(state, role);
  const unavailable = readiness && !canStartLaunch(readiness) ? readiness.reason : "";
  const last = role && recentRoleConversation(role.id, project, state);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const open = async (newTopic: boolean) => {
    if (pending.current || !role || (newTopic ? !!unavailable : !last)) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await openRoleConversation(role, project, { newTopic });
      onOpened?.();
      onClose();
    } catch (error) {
      setError(errorText(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t("单角色会话", "Single-role chat")}
      className="role-conversation-picker"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <div className="role-conversation-fields">
        <div>
          <span>{t("执行角色", "Role")}</span>
          <Select
            label={t("选择角色", "Choose a role")}
            placeholder={t("选择角色", "Choose a role")}
            value={roleId}
            options={roles.map((entry) => ({ value: entry.id, label: entry.name }))}
            disabled={busy || !roles.length}
            onValueChange={(id) => {
              setRoleId(id);
              setError("");
            }}
          />
        </div>
        <div>
          <span>{t("执行项目", "Project")}</span>
          <Select
            label={t("选择项目", "Choose a project")}
            value={project}
            options={[
              { value: "", label: t("会话独立目录", "Conversation directory") },
              ...projects.map((entry) => ({ value: entry.id, label: entry.name })),
            ]}
            disabled={busy}
            onValueChange={(id) => {
              setProject(id);
              setError("");
            }}
          />
        </div>
        {(error || unavailable || !roles.length) && (
          <p className="form-hint" role="status">
            {error ||
              unavailable ||
              t("请先在设置中创建角色。", "Create a role in Settings first.")}
          </p>
        )}
      </div>
      <div className="modal-actions">
        {last && (
          <Button
            className="secondary"
            disabled={busy}
            title={last.name}
            onClick={() => void open(false)}
          >
            {t("继续最近会话", "Continue recent chat")}
          </Button>
        )}
        <Button
          className="primary"
          loading={busy}
          disabled={!role || !!unavailable}
          onClick={() => void open(true)}
        >
          {t("新建角色会话", "New role chat")}
        </Button>
      </div>
    </Modal>
  );
}
