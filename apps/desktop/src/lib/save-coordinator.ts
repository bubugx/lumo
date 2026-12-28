/** A flush waits for the snapshot which includes that caller's changes. New
 * streaming events may schedule another save without extending earlier waits. */
export function createSaveCoordinator(write: () => Promise<void>, currentState?: () => object) {
  let requested = 0,
    completed = 0,
    running = false;
  let disposed = false;
  const disposedError = new Error("工作空间已重新载入，请重试");
  let inFlight: { revision: number; state?: object; result: Promise<void> } | undefined;
  const waiters: {
    revision: number;
    resolve: () => void;
    reject: (error: unknown) => void;
  }[] = [];
  async function pump() {
    if (disposed || running) return;
    running = true;
    try {
      while (!disposed && completed < requested) {
        const revision = requested;
        const state = currentState?.();
        const result = write();
        inFlight = { revision, state, result };
        await result;
        inFlight = undefined;
        completed = revision;
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].revision <= completed) waiters.splice(i, 1)[0].resolve();
        }
        // Give input, IPC and paint a turn before capturing another snapshot.
        if (completed < requested) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } catch (error) {
      requested = completed;
      for (const waiter of waiters.splice(0)) waiter.reject(error);
    } finally {
      inFlight = undefined;
      running = false;
    }
  }
  function enqueue() {
    if (disposed) return Promise.reject(disposedError);
    // Share only a write that already captured this exact immutable state.
    // A later queued edit or a completed save requires a fresh native check.
    const shared =
      inFlight?.state && inFlight.revision === requested && inFlight.state === currentState?.();
    const revision = shared ? requested : ++requested;
    const result = new Promise<void>((resolve, reject) =>
      waiters.push({ revision, resolve, reject }),
    );
    // Edits in the same event turn share one captured snapshot and disk write.
    queueMicrotask(() => void pump());
    return result;
  }
  return Object.assign(enqueue, {
    dispose(): Promise<void> {
      disposed = true;
      for (const waiter of waiters.splice(0)) waiter.reject(disposedError);
      // Native IPC cannot be cancelled. Its replacement must wait until the
      // last old write has settled before reading or publishing a new state.
      return (
        inFlight?.result.then(
          () => {},
          () => {},
        ) ?? Promise.resolve()
      );
    },
  });
}

export function createScheduledSave(
  write: () => Promise<void>,
  onError: (error: unknown) => void,
  currentState?: () => object,
) {
  const enqueue = createSaveCoordinator(write, currentState);
  let disposed = false;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let outputTimer: ReturnType<typeof setTimeout> | undefined;

  function clearTimers() {
    clearTimeout(editTimer);
    clearTimeout(outputTimer);
    editTimer = outputTimer = undefined;
  }
  function flush() {
    clearTimers();
    return enqueue();
  }

  const autoSave = () =>
    void flush().catch((error) => {
      if (!disposed) onError(error);
    });
  return {
    schedule(replayableOutput: boolean) {
      if (disposed) return;
      if (replayableOutput) {
        // The host can replay this output after a reload. Keep a fixed deadline
        // so a continuous stream can share a snapshot without delaying it forever.
        outputTimer ??= setTimeout(autoSave, 20_000);
      } else {
        clearTimeout(editTimer);
        editTimer = setTimeout(autoSave, 400);
      }
    },
    flush,
    dispose() {
      disposed = true;
      clearTimers();
      return enqueue.dispose();
    },
  };
}
