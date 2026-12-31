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
  const enqueue = createSaveCoordinator(async () => {
    await write();
    resetAutomaticDelay();
    // A manual retry may have captured its snapshot before more edits arrived.
    if (deferredChange !== undefined) schedule(deferredChange);
  }, currentState);
  let disposed = false;
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let outputTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 0;
  let retryAt = 0;
  let deferredChange: boolean | undefined;

  function clearTimers() {
    clearTimeout(editTimer);
    clearTimeout(outputTimer);
    clearTimeout(retryTimer);
    editTimer = outputTimer = retryTimer = undefined;
  }
  function resetAutomaticDelay() {
    retryAt = retryDelay = 0;
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  function flush() {
    deferredChange = undefined;
    clearTimeout(editTimer);
    clearTimeout(outputTimer);
    editTimer = outputTimer = undefined;
    return enqueue();
  }

  function autoSave() {
    if (disposed || waitForRetry()) return;
    void flush().catch((error) => {
      if (!disposed) onError(error);
    });
  }
  function waitForRetry() {
    const remaining = retryAt - performance.now();
    if (remaining <= 0) return false;
    retryTimer ??= setTimeout(() => {
      retryTimer = undefined;
      autoSave();
    }, Math.ceil(remaining));
    return true;
  }
  function schedule(replayableOutput: boolean) {
    if (disposed) return;
    if (waitForRetry()) {
      if (deferredChange !== false) deferredChange = replayableOutput;
      return;
    }
    if (replayableOutput) {
      // The host can replay this output after a reload. Keep a fixed deadline
      // so a continuous stream can share a snapshot without delaying it forever.
      outputTimer ??= setTimeout(autoSave, 20_000);
    } else {
      clearTimeout(editTimer);
      editTimer = setTimeout(autoSave, 400);
    }
  }
  return {
    schedule,
    flush,
    deferAutomatic() {
      if (disposed) return;
      // An unresolved conflict can require another full disk read. Coalesce
      // output and ordinary edits until a retry is due. Explicit flushes can
      // still try immediately, including when the user resends a message.
      clearTimers();
      retryDelay = retryDelay ? Math.min(retryDelay * 2, 60_000) : 8_000;
      retryAt = performance.now() + retryDelay;
      waitForRetry();
    },
    resetAutomaticDelay,
    dispose() {
      disposed = true;
      clearTimers();
      return enqueue.dispose();
    },
  };
}
