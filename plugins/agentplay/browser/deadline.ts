/** Bound host bridge waits without changing or retrying the underlying operation. */
export function withDeadline(operation, milliseconds, message) {
  let timer;
  return Promise.race([
    Promise.resolve(operation),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(message)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}
