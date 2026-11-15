import { create } from "zustand";
export const useDesignFocus = create<{
  pluginId: string;
  sessionId: string;
  projectId: string;
  nodeId: string;
  revision: number;
}>(() => ({
  pluginId: "",
  sessionId: "",
  projectId: "",
  nodeId: "",
  revision: 0,
}));
