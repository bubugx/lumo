import { expect, test } from "vitest";
import { pairingCode, pairingLink, parsePairingLink, encode64 } from "@lumo/protocol";
const fields = [
  "https://relay.example.com",
  "r".repeat(24),
  "t".repeat(48),
  encode64(new Uint8Array(32)),
] as const;
test("computer pairing uses a versioned clipboard string and preserves mobile QR credentials", () => {
  const code = pairingCode(...fields),
    link = pairingLink(...fields);
  expect(code).toMatch(/^LUMO1\.[A-Za-z0-9_-]+$/);
  expect(parsePairingLink(code)).toEqual(parsePairingLink(link));
  expect(parsePairingLink("  " + code.slice(0, 80) + "\n" + code.slice(80) + "  ")).toEqual(
    parsePairingLink(link),
  );
});
test("damaged or incompatible clipboard input fails without exposing its private content", () => {
  for (const code of [
    "LUMO2.private",
    "LUMO1.a",
    "LUMO1.****",
    "not-a-code",
    "LUMO1." + "a".repeat(5000),
  ]) {
    expect(() => parsePairingLink(code)).toThrow(/配对/);
    try {
      parsePairingLink(code);
    } catch (error) {
      expect((error as Error).message).not.toContain(code);
    }
  }
  for (const link of [
    pairingLink(...fields).replace("https%3A", "http%3A"),
    pairingLink(...fields).replace("room=", "room=.."),
    pairingLink(...fields).replace("key=", "key=broken"),
  ])
    expect(() => parsePairingLink(link)).toThrow();
});
