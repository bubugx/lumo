/** A flush waits for the snapshot which includes that caller's changes. New
 * streaming events may schedule another save without extending earlier waits. */
export function createSaveCoordinator(write: () => Promise<void>) {
  let requested = 0,
    completed = 0,
    running = false;
  const waiters: {
    revision: number;
    resolve: () => void;
    reject: (error: unknown) => void;
  }[] = [];
  async function pump() {
    if (running) return;
    running = true;
    try {
      while (completed < requested) {
        const revision = requested;
        await write();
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
      running = false;
    }
  }
  return () => {
    const revision = ++requested;
    const result = new Promise<void>((resolve, reject) =>
      waiters.push({ revision, resolve, reject }),
    );
    // Edits in the same event turn share one captured snapshot and disk write.
    queueMicrotask(() => void pump());
    return result;
  };
}

export function createScheduledSave(write: () => Promise<void>, onError: (error: unknown) => void) {
  const enqueue = createSaveCoordinator(write);
  let editTimer: ReturnType<typeof setTimeout> | undefined;
  let outputTimer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    clearTimeout(editTimer);
    clearTimeout(outputTimer);
    editTimer = outputTimer = undefined;
    return enqueue();
  }

  const autoSave = () => void flush().catch(onError);
  return {
    schedule(replayableOutput: boolean) {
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
  };
}
