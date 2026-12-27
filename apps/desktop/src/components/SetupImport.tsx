import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { AgentImport } from "./AgentImport";
import { Modal } from "./Modal";

export function SetupImport({
  agentId,
  onClose,
  onOpenSession,
}: {
  agentId: string;
  onClose: () => void;
  onOpenSession: () => void;
}) {
  return (
    <Modal
      title={translate("从其他 Agent 导入", "Import from another agent")}
      className="setup-import"
      onClose={onClose}
    >
      <p className="setup-import-description">
        {translate(
          "选择来源 Agent，预览并勾选要迁移的 MCP、Skills、规则或历史会话。导入后可返回连接设置继续开始工作。",
          "Choose a source agent, then preview and select MCP, Skills, rules, or past sessions to import. Return to connection setup when the import finishes.",
        )}
      </p>
      <AgentImport initialAgentId={agentId} onOpenSession={onOpenSession} />
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          {translate("返回连接设置", "Back to connection setup")}
        </Button>
      </div>
    </Modal>
  );
}
