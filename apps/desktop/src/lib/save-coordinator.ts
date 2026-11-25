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
          if (waiters[i].revision <= completed)
            waiters.splice(i, 1)[0].resolve();
        }
        // Give input, IPC and paint a turn before capturing another snapshot.
        if (completed < requested)
          await new Promise((resolve) => setTimeout(resolve, 0));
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
    void pump();
    return result;
  };
}
