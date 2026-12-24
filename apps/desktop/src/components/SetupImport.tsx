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
    <Modal title="从其他 Agent 导入" className="setup-import" onClose={onClose}>
      <p className="setup-import-description">
        选择来源 Agent，预览并勾选要迁移的
        MCP、Skills、规则或历史会话。导入后可返回连接设置继续开始工作。
      </p>
      <AgentImport initialAgentId={agentId} onOpenSession={onOpenSession} />
      <div className="modal-actions">
        <Button className="secondary" onClick={onClose}>
          返回连接设置
        </Button>
      </div>
    </Modal>
  );
}
