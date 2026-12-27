import type { RemoteModelOptions } from "@lumo/protocol/remote-types";
import {
  reasoningEffortLabel as formatReasoningEffort,
  type ReasoningEffort,
} from "@lumo/protocol/reasoning-effort";
import { localize } from "./mobile-copy";

export const reasoningEffortLabel = (value: string, choices?: ReasoningEffort[]) =>
  formatReasoningEffort(value, choices, localize);

export function selectedReasoningModel(catalog: RemoteModelOptions | undefined, value: string) {
  const model = value.startsWith("custom:")
    ? undefined
    : value.startsWith("native:")
      ? catalog?.native.find((model) => model.id === value.slice(7))
      : catalog?.native.find((model) => model.isDefault);
  if (model?.supportedReasoningEfforts?.length || !catalog?.reasoningEfforts?.length) return model;
  return {
    id: "",
    name: "",
    ...model,
    supportedReasoningEfforts: catalog.reasoningEfforts,
  };
}
