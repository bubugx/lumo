import { useHub } from "./store";
import type { Role } from "./types";

/** Publish before saving; roll back only our own value if persistence fails. */
export async function saveRole(next: Role) {
  const hub = useHub.getState();
  const previous = hub.roles.find((item) => item.id === next.id);
  const saved = {
    ...next,
    configurationVersion: (previous ? previous.configurationVersion || 1 : 0) + 1,
  };
  hub.update({
    roles: previous
      ? hub.roles.map((item) => (item.id === next.id ? saved : item))
      : [...hub.roles, saved],
  });
  try {
    await useHub.getState().save();
    return saved;
  } catch (error) {
    const current = useHub.getState();
    if (current.roles.find((item) => item.id === next.id) === saved) {
      current.update({
        roles: previous
          ? current.roles.map((item) => (item.id === next.id ? previous : item))
          : current.roles.filter((item) => item.id !== next.id),
      });
      await useHub
        .getState()
        .save()
        .catch(() => {});
    }
    throw error;
  }
}
