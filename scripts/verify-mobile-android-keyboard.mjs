// Exercise the installed React Native KeyboardAvoidingView, with only its
// native view/event boundaries adapted. This is not an Android device test.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { runInNewContext } from "node:vm";

const require = createRequire(new URL("../node_modules/expo/package.json", import.meta.url));
const { transformSync, parseSync } = require("@babel/core");
const sourcePath =
  require.resolve("react-native/Libraries/Components/Keyboard/KeyboardAvoidingView");
const source = await readFile(sourcePath, "utf8");
const { code } = transformSync(source, {
  filename: sourcePath,
  configFile: false,
  babelrc: false,
  presets: [require.resolve("@react-native/babel-preset")],
});
const listeners = new Map();
const Keyboard = {
  isVisible: () => false,
  addListener: (name, listener) => {
    listeners.set(name, listener);
    return { remove: () => listeners.delete(name) };
  },
};
const exports = {};
const native = {
  "../../LayoutAnimation/LayoutAnimation": { configureNext() {} },
  "../../StyleSheet/StyleSheet": { compose: (first, second) => [first, second] },
  "../../Utilities/Platform": { OS: "android" },
  "../AccessibilityInfo/AccessibilityInfo": {},
  "../View/View": "NativeView",
  "./Keyboard": Keyboard,
};
runInNewContext(code, {
  exports,
  require: (name) => native[name] || require(name),
});
const KeyboardAvoidingView = exports.default;
const appSource = await readFile("apps/mobile/App.tsx", "utf8");
const taskSource = await readFile("apps/mobile/TaskCenter.tsx", "utf8");
const parse = (text) =>
  parseSync(text, {
    filename: "App.tsx",
    configFile: false,
    babelrc: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
const walk = (node, visit) => {
  if (!node || typeof node !== "object") return;
  if (node.type) visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "loc" || key === "tokens" || key === "comments") continue;
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else if (value && typeof value === "object") walk(value, visit);
  }
};
const attribute = (node, name) =>
  node.openingElement.attributes.find((item) => item.name?.name === name);
const appTree = parse(appSource);
let root;
const appAvoiders = [];
walk(appTree, (node) => {
  if (node.type !== "JSXElement") return;
  if (attribute(node, "testID")?.value?.value === "mobile-app-viewport") root = node;
  if (node.openingElement.name.name === "KeyboardAvoidingView") appAvoiders.push(node);
});
assert(root, "the app root must have a keyboard regression anchor");
assert.equal(root.openingElement.name.name, "KeyboardAvoidingView");
const behavior = (node, os, text = appSource) => {
  const expression = attribute(node, "behavior").value.expression;
  return runInNewContext(text.slice(expression.start, expression.end), { Platform: { OS: os } });
};
assert.equal(behavior(root, "android"), "padding");
assert.equal(behavior(root, "ios"), undefined);
assert.equal(behavior(root, "web"), undefined);
let containsNavigation = false;
walk(root, (node) => {
  if (
    node.type === "JSXElement" &&
    attribute(node, "testID")?.value?.value === "mobile-bottom-navigation"
  )
    containsNavigation = true;
});
assert(containsNavigation, "avoidance must include the whole root, not start below the header");
assert.equal(appAvoiders.length, 3);
assert.equal(behavior(appAvoiders[1], "android"), undefined, "do not apply avoidance twice");
assert.equal(behavior(appAvoiders[1], "ios"), "padding");
assert.equal(behavior(appAvoiders[2], "android"), "padding", "Modal has its own window");
const taskTree = parse(taskSource);
let taskAvoider;
walk(taskTree, (node) => {
  if (node.type === "JSXElement" && node.openingElement.name.name === "KeyboardAvoidingView")
    taskAvoider = node;
});
assert.equal(behavior(taskAvoider, "android", taskSource), "padding");

const checks = [];
const pass = (name, details = {}) => {
  checks.push({ name, ...details });
  console.log("PASS", name, JSON.stringify(details));
};
pass("production root and independent modals avoid Android IME; iOS and Web delegation remains");
const create = async (height) => {
  const view = new KeyboardAvoidingView({
    behavior: behavior(root, "android"),
    style: { flex: 1, minHeight: 0 },
    children: "app",
  });
  // React's mounted state writer is replaced; all keyboard geometry, event
  // handling and rendering below execute the installed RN implementation.
  view.setState = (state) => {
    view.state = { ...view.state, ...state };
  };
  view.componentDidMount();
  await view._onLayout({
    persist() {},
    nativeEvent: { layout: { x: 0, y: 0, width: 393, height } },
  });
  return view;
};
const padding = (view) => view.render().props.style[1]?.paddingBottom ?? 0;
const show = async (view, screenY, height = 344) => {
  listeners.get("keyboardDidShow")({
    endCoordinates: { screenY, screenX: 0, width: 393, height },
    duration: 0,
    easing: "keyboard",
  });
  await view._updateBottomIfNecessary();
};
const view = await create(852);
await show(view, 508);
assert.equal(padding(view), 344);
assert.equal(852 - padding(view), 508);
pass("edge-to-edge root that did not resize ends above keyboard", {
  root: 852,
  keyboardTop: 508,
  padding: padding(view),
});

await show(view, 448, 404);
assert.equal(padding(view), 404);
pass("changed keyboard height updates visible content bottom", {
  keyboardTop: 448,
  padding: padding(view),
});

await view._onLayout({
  persist() {},
  nativeEvent: { layout: { x: 0, y: 0, width: 852, height: 393 } },
});
await show(view, 220, 173);
assert.equal(padding(view), 173);
pass("rotation recalculates overlap from the current root layout", { root: 393, keyboardTop: 220 });

listeners.get("keyboardDidHide")({
  endCoordinates: { screenY: 393, screenX: 0, width: 852, height: 0 },
  duration: 0,
});
await view._updateBottomIfNecessary();
assert.equal(padding(view), 0);
view.componentWillUnmount();
assert.equal(listeners.size, 0);
pass("keyboard hide restores full layout and unmount removes listeners");

const resized = await create(508);
await show(resized, 508);
assert.equal(padding(resized), 0);
resized.componentWillUnmount();
pass("an Android window already resized by the system receives no second inset");

const config = JSON.parse(await readFile("apps/mobile/app.json", "utf8")).expo;
const {
  getWindowSoftInputModeMode,
} = require("@expo/config-plugins/build/android/WindowSoftInputMode");
assert.equal(getWindowSoftInputModeMode(config), "adjustResize");
assert.notEqual(config.android.edgeToEdgeEnabled, false);
let generatedProjectChecked = false;
try {
  const manifest = await readFile("apps/mobile/android/app/src/main/AndroidManifest.xml", "utf8");
  const gradle = await readFile("apps/mobile/android/gradle.properties", "utf8");
  assert(manifest.includes('android:windowSoftInputMode="adjustResize"'));
  assert(/^edgeToEdgeEnabled=true$/m.test(gradle));
  generatedProjectChecked = true;
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
pass("Expo config uses adjustResize with edge-to-edge enabled", { generatedProjectChecked });

const outputIndex = process.argv.indexOf("--output");
if (outputIndex >= 0) {
  const output = resolve(process.argv[outputIndex + 1]);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(
    output,
    JSON.stringify(
      {
        passed: true,
        checks,
        reactNativeVersion: require("react-native/package.json").version,
        scope:
          "Installed React Native KeyboardAvoidingView implementation with adapted native event/view boundaries and production JSX wiring. Not a device or emulator test.",
        limitations: [
          "No responsive Android device/emulator available; OEM IME and visual native layout remain unverified.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
}
