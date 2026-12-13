import { isIP } from "node:net";

// Trust only the immediate, explicitly configured reverse proxy. Earlier values
// in a forwarded chain are never trusted, including a client-supplied prefix.
export function proxyTrust(addresses: string | string[] = "") {
  const values = (Array.isArray(addresses) ? addresses : addresses.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  if (!values.length) return false;
  if (values.some((value) => !isIP(value)))
    throw new Error("Trusted proxy addresses must be explicit IP addresses");
  const trusted = new Set(values);
  return (address, hop) => hop === 0 && trusted.has(address.replace(/^::ffff:/, ""));
}
