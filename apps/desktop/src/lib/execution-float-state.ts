import { create } from "zustand";

// Responsive visibility is transient: it must never overwrite the user's
// saved desktop preference when sidebars or window dimensions change.
export const useExecutionFloat = create<{
  compact: boolean;
  manualOpen: boolean;
  setCompact: (compact: boolean) => void;
  reset: () => void;
}>((set) => ({
  compact: true,
  manualOpen: false,
  setCompact: (compact) =>
    set((state) => (state.compact === compact ? state : { compact, manualOpen: false })),
  reset: () => set({ manualOpen: false }),
}));

export function executionFloatVisible(
  state: { compact: boolean; manualOpen: boolean },
  enabled: boolean,
  hasContent = true,
) {
  return state.compact ? state.manualOpen : enabled && (state.manualOpen || hasContent);
}
