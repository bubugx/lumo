/** Native plugin APIs authorize against the persisted hub snapshot. Flush each
 * immutable store version once, sharing the barrier across panels and requests.
 * Failed saves are evicted so retrying a plugin can recover. */
const synced = new WeakMap<object, Promise<void>>();
export function syncPluginState(state: {
  save: () => Promise<void>;
}): Promise<void> {
  let pending = synced.get(state);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => state.save())
      .catch((error) => {
        synced.delete(state);
        throw error;
      });
    synced.set(state, pending);
  }
  return pending;
}
