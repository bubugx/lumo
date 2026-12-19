import { setTimeout as delay } from "node:timers/promises";

// Stop scheduling after a failure, abort active reads, and settle all workers
// before returning. Results keep input order regardless of completion order.
export async function mapConcurrent(items, concurrency, task) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4)
    throw Error("Read concurrency must be between 1 and 4");
  const results = new Array(items.length),
    controller = new AbortController();
  let next = 0,
    failure;
  const worker = async () => {
    while (!controller.signal.aborted && next < items.length) {
      const index = next++;
      try {
        results[index] = await task(items[index], index, controller.signal);
      } catch (error) {
        failure ??= error;
        controller.abort(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failure) throw failure;
  return results;
}

// Only GET transport failures and temporary HTTP responses can be retried.
// Parsing, checksum and signature failures are permanent and remain visible.
export async function readWithRetry(
  url,
  {
    fetch: request = fetch,
    consume = (response) => response.json(),
    timeout = 30_000,
    signal,
    sleep = delay,
    redirect = "follow",
  } = {},
) {
  if (!Number.isInteger(timeout) || timeout <= 0)
    throw Error("Read timeout must be positive milliseconds");
  const deadline = performance.now() + timeout;
  for (let attempt = 0; ; attempt++) {
    let response,
      transient = false,
      wait = 1000 * 2 ** attempt;
    try {
      signal?.throwIfAborted();
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      response = await request(url, {
        redirect,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(remaining)])
          : AbortSignal.timeout(remaining),
      });
      if (!response.ok) {
        transient = [408, 429, 500, 502, 503, 504].includes(response.status);
        const after = response.headers.get("retry-after");
        if (after !== null) wait = Number(after) * 1000;
        throw Error(`Read failed (HTTP ${response.status}): ${new URL(url).pathname}`);
      }
      return await consume(response);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      transient ||=
        ["TimeoutError", "AbortError"].includes(error.name) ||
        (error.name === "TypeError" &&
          (!response || /^(?:UND_ERR_|ECONN|EPIPE)/.test(error.cause?.code || "")));
      if (
        !transient ||
        attempt >= 2 ||
        !Number.isFinite(wait) ||
        wait < 0 ||
        wait > 5000 ||
        wait >= deadline - performance.now()
      )
        throw error;
    } finally {
      await response?.body?.cancel().catch(() => {});
    }
    await sleep(wait, undefined, { signal });
  }
}
