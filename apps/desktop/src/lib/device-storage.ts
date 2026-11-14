import { call } from "./bridge";
export const deviceRead = (key: string) =>
  call<string | null>("device_controller_storage", { action: "read", key });
export const deviceWrite = async (key: string, value: string) => {
  await call("device_controller_storage", { action: "write", key, value });
};
export const deviceRemove = async (key: string) => {
  await call("device_controller_storage", { action: "remove", key });
};
function parts(raw: string | null): string[] | undefined {
  if (!raw) return;
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return;
  if (
    parsed?.version !== 1 ||
    !Array.isArray(parsed.parts) ||
    !parsed.parts.length ||
    parsed.parts.length > 40 ||
    !parsed.parts.every(
      (key: unknown, index: number) =>
        typeof key === "string" &&
        /^coordination-part\.[a-f0-9-]{36}\.[0-9]{1,2}$/.test(key) &&
        key.endsWith(`.${index}`),
    )
  )
    throw new Error("协作记录索引无效，原数据未覆盖");
  return parsed.parts;
}
/** The vault limits each credential to 1 MiB. Publish a new chunk manifest last
 * so interruption cannot mix old and new records. Old generations are removed
 * only after successful publication; pairings never share these data chunks. */
export const coordinationStorage = {
  async read() {
    const raw = await deviceRead("coordination"),
      keys = parts(raw);
    if (!keys) return raw;
    return (
      await Promise.all(
        keys.map(async (key) => {
          const value = await deviceRead(key);
          if (value === null) throw new Error("协作记录不完整");
          return value;
        }),
      )
    ).join("");
  },
  async write(value: string) {
    const old = parts(await deviceRead("coordination")) || [],
      generation = crypto.randomUUID(),
      keys: string[] = [];
    try {
      for (let offset = 0; offset < value.length;) {
        let end = Math.min(value.length, offset + 128000);
        const code = value.charCodeAt(end - 1);
        if (end < value.length && code >= 0xd800 && code <= 0xdbff) end--;
        const key = `coordination-part.${generation}.${keys.length}`;
        await deviceWrite(key, value.slice(offset, end));
        keys.push(key);
        offset = end;
      }
      if (keys.length > 40) throw new Error("协作记录超过本机存储上限");
      await deviceWrite(
        "coordination",
        JSON.stringify({ version: 1, parts: keys }),
      );
    } catch (error) {
      await Promise.allSettled(keys.map(deviceRemove));
      throw error;
    }
    await Promise.allSettled(old.map(deviceRemove));
  },
};
