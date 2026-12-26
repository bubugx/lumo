import assert from "node:assert/strict";
import test from "node:test";
import { remoteMessage } from "../../packages/i18n/remote-messages.ts";
import {
  createLocaleStore,
  parseLanguagePreference,
  resolveLocale,
  translate,
} from "../../packages/i18n/index.ts";

test("system preference maps every Chinese locale to Chinese and other locales to English", () => {
  for (const language of ["zh", "zh-CN", "zh-Hant-TW", "zh-HK", " zh_CN ", "ZH-SG"]) {
    assert.equal(resolveLocale("system", language), "zh-CN", language);
  }
  for (const language of ["en-GB", "fr-FR", "ja-JP", "yue-HK", "es-419", "zho", null, undefined]) {
    assert.equal(resolveLocale("system", language), "en", language);
  }
  assert.equal(resolveLocale("en", "zh-CN"), "en");
  assert.equal(resolveLocale("zh-CN", "fr-FR"), "zh-CN");
});

test("invalid and missing persisted choices follow the system", () => {
  for (const value of [null, undefined, "", true, {}, "es", "zh-TW"]) {
    assert.equal(parseLanguagePreference(value), "system");
  }
});

test("explicit locale is persistent and system changes are applied only in system mode", () => {
  let language = "en-GB";
  let saved = "system";
  const options = {
    readPreference: () => saved,
    writePreference: (preference) => {
      saved = preference;
    },
    getSystemLanguage: () => language,
  };
  const store = createLocaleStore(options);
  const changes = [];
  const stop = store.subscribe(() => changes.push([store.getPreference(), store.getLocale()]));
  store.setPreference("zh-CN");
  assert.equal(createLocaleStore(options).getPreference(), "zh-CN");
  language = "zh-HK";
  store.refreshSystemLanguage();
  language = "fr-FR";
  store.refreshSystemLanguage();
  store.setPreference("system");
  language = "zh-SG";
  store.refreshSystemLanguage();
  stop();
  store.setPreference("en");
  assert.deepEqual(changes, [
    ["zh-CN", "zh-CN"],
    ["system", "en"],
    ["system", "zh-CN"],
  ]);
});

test("known remote errors follow the receiving interface locale", () => {
  const failure = "Error: 远程桌面已关闭，请重新连接";
  assert.equal(remoteMessage("en", failure), "The remote desktop closed. Reconnect to continue.");
  assert.equal(remoteMessage("zh-CN", failure), failure);
  assert.equal(
    remoteMessage("en", "Agent: 远程桌面已关闭，请重新连接"),
    "Agent: 远程桌面已关闭，请重新连接",
  );
  assert.equal(remoteMessage("en", undefined), "");
});

test("interpolation follows the selected language's argument order", () => {
  assert.equal(
    translate("en", "{0} 选择了 {1}", "{1} was selected by {0}", "Alex", "Model A"),
    "Model A was selected by Alex",
  );
  assert.equal(translate("zh-CN", "{0} 选择了 {1}", "", "Alex", "Model A"), "Alex 选择了 Model A");
});
