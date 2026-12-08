import { afterEach, expect, test, vi } from "vitest";
import { assertCurrentService, serviceAddress } from "../src/lib/service";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("deployment API is normalized and legacy per-user overrides are ignored", () => {
  vi.stubEnv("VITE_LUMO_API", "https://api.lumo.example/");
  const getItem = vi.fn(() => "https://legacy.example");
  vi.stubGlobal("localStorage", { getItem });
  expect(serviceAddress()).toBe("https://api.lumo.example");
  expect(getItem).not.toHaveBeenCalled();
  expect(() => assertCurrentService("https://api.lumo.example/")).not.toThrow();
  expect(() => assertCurrentService("https://legacy.example")).toThrow(
    "重新连接手机",
  );
});

test("local development defaults to the bundled service configuration", () => {
  vi.stubEnv("VITE_LUMO_API", "");
  vi.stubEnv("DEV", true);
  expect(serviceAddress()).toBe("http://127.0.0.1:4545");
});

test("insecure public deployment addresses are rejected", () => {
  vi.stubEnv("VITE_LUMO_API", "http://api.lumo.example");
  expect(serviceAddress).toThrow("HTTPS");
});

test("a frontend build without injected configuration only uses loopback", () => {
  vi.stubEnv("VITE_LUMO_API", "");
  vi.stubEnv("DEV", false);
  expect(serviceAddress()).toBe("http://127.0.0.1:4545");
});
