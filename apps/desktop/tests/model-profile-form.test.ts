// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ModelProfileForm } from "../src/components/ModelProfileForm";
import { setLanguagePreference } from "../src/lib/i18n";
import type { Profile } from "../src/lib/types";

const profile: Profile = {
  id: "profile-1",
  name: "Test gateway",
  protocol: "openai",
  baseUrl: "https://example.test/v1",
  model: "fixture-model",
  hasKey: true,
};
const mock = vi.hoisted(() => ({ call: vi.fn(), update: vi.fn(), save: vi.fn(), nextId: 0 }));
vi.mock("../src/lib/bridge", () => ({
  call: mock.call,
  errorText: String,
  uid: () => String(++mock.nextId),
}));
vi.mock("../src/lib/store", () => ({
  useHub: () => ({ profiles: [profile], update: mock.update, save: mock.save }),
}));
vi.mock("../src/components/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../src/components/Select", () => ({
  Select: () => null,
  SelectField: () => null,
}));
vi.mock("../src/components/ModelRecommendations", () => ({
  modelProtocols: ["openai"],
  modelInterfaces: { openai: "OpenAI Chat Completions" },
}));

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  await setLanguagePreference("system");
});

async function renderProfile() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("en");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onClose = vi.fn();
  await act(async () => root.render(createElement(ModelProfileForm, { profile, onClose })));

  return {
    container,
    onClose,
    details: container.querySelector("details")!,
    rows: () => [...container.querySelectorAll(".model-header-row")],
    async click(label: string, parent: ParentNode = container) {
      const control = [...parent.querySelectorAll<HTMLButtonElement>("button, summary")].find(
        (element) => (element.getAttribute("aria-label") || element.textContent?.trim()) === label,
      );
      if (!control) throw new Error(`Missing control: ${label}`);
      await act(async () => control.click());
    },
    async submit() {
      await act(async () => container.querySelector("form")!.requestSubmit());
    },
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

async function inputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("loads credentials and edits multiple headers without putting secrets in the hub profile", async () => {
  mock.call.mockImplementation(async (command: string) => {
    if (command === "load_model_key") return "fixture-key";
    if (command === "load_model_headers") return { "X-Workspace": "fixture-workspace" };
  });
  const view = await renderProfile();
  try {
    expect(view.details.open).toBe(false);
    const key = view.container.querySelector<HTMLInputElement>(".model-key-field input")!;
    expect(key.type).toBe("password");
    await view.click("Show API key");
    expect(key.type).toBe("text");
    await view.click("Hide API key");
    expect(key.type).toBe("password");

    await view.click("Advanced settings");
    expect(view.details.open).toBe(true);
    const [firstName, firstValue] = view.rows()[0].querySelectorAll("input");
    expect(firstName.value).toBe("X-Workspace");
    expect(firstValue.value).toBe("fixture-workspace");
    expect(firstValue.type).toBe("text");

    await view.click("Add header");
    const [secondName, secondValue] = view.rows()[1].querySelectorAll("input");
    await inputValue(secondName, "Bad Header");
    await view.submit();
    expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
      "Enter a valid header name.",
    );
    await inputValue(secondName, "HoSt");
    await view.submit();
    expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
      "This header is managed by the model gateway.",
    );
    await inputValue(secondName, "x-workspace");
    await view.click("Advanced settings");
    await view.submit();
    expect(view.details.open).toBe(true);
    expect(view.container.querySelector("[role=alert]")?.textContent).toBe(
      "Header names must be unique.",
    );
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.call).toHaveBeenCalledTimes(2);

    await inputValue(secondName, "User-Agent");
    await inputValue(secondValue, "Lumo fixture");
    await view.click("Add header");
    await view.click("Remove header", view.rows()[2]);
    expect(view.rows()).toHaveLength(2);
    await view.submit();
    expect(mock.call).toHaveBeenLastCalledWith("save_model_key", {
      profileId: profile.id,
      key: "fixture-key",
      headers: { "X-Workspace": "fixture-workspace", "User-Agent": "Lumo fixture" },
    });
    expect(mock.update).toHaveBeenCalledWith({ profiles: [profile] });
    expect(mock.save).toHaveBeenCalledOnce();
    expect(view.onClose).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});

test("leaves saved request headers intact if credentials could not be read", async () => {
  mock.call.mockImplementation(async (command: string) => {
    if (command === "load_model_key") return "fixture-key";
    if (command === "load_model_headers") throw new Error("Credential read failed");
  });
  const view = await renderProfile();
  try {
    await view.click("Advanced settings");
    expect(view.container.querySelector("[role=alert]")?.textContent).toContain(
      "Could not read request headers.",
    );
    expect(view.container.querySelector("fieldset")?.disabled).toBe(true);
    await view.submit();
    expect(mock.call).toHaveBeenLastCalledWith("save_model_key", {
      profileId: profile.id,
      key: "fixture-key",
      headers: undefined,
    });
  } finally {
    await view.unmount();
  }
});

test("masks saved authentication headers until explicitly revealed", async () => {
  mock.call.mockImplementation(async (command: string) => {
    if (command === "load_model_key") return "fixture-key";
    if (command === "load_model_headers")
      return { aUtHoRiZaTiOn: "Bearer synthetic-token", "X-API-Key": "synthetic-key" };
  });
  const view = await renderProfile();
  try {
    await view.click("Advanced settings");
    const [authorization, apiKey] = view.rows().map((row) => row.querySelectorAll("input")[1]);
    expect(authorization.type).toBe("password");
    expect(apiKey.type).toBe("password");
    await view.click("Show header value", view.rows()[0]);
    expect(authorization.type).toBe("text");
    expect(apiKey.type).toBe("password");
    await view.click("Hide header value", view.rows()[0]);
    expect(authorization.type).toBe("password");
  } finally {
    await view.unmount();
  }
});
