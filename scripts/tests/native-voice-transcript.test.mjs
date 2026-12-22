import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test(
  "macOS dictation retains completed phrases and replaces only the current hypothesis",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lumo-voice-transcript-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const main = join(directory, "main.swift");
    const executable = join(directory, "verify");
    await writeFile(
      main,
      `
var timed = SpeechTranscript()
timed.update("第一句话", utterance: "第一句话", span: (0.1, 0.8))
timed.update("下一句", utterance: "下一句", span: (1.4, 1.8))
precondition(timed.text == "第一句话 下一句")
timed.update("下一句话", utterance: "下一句话", span: (1.4, 2.2))
precondition(timed.text == "第一句话 下一句话")
timed.update("第一句话，下一句话。", utterance: "下一句话。", span: (0.1, 2.2))
precondition(timed.text == "第一句话，下一句话。")
timed.commit()
timed.update("第三句话", utterance: "第三句话", span: (0.0, 0.9))
precondition(timed.text == "第一句话，下一句话。 第三句话")
precondition(timed.utterance == "第三句话")

var replayed = SpeechTranscript()
replayed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0.0, 1.0))
replayed.commit()
// A restarted Speech recognition task may replay the previous final result
// once. It must not turn one spoken request into two requests.
replayed.update("帮我打开浏览器", utterance: "帮我打开浏览器", span: (0.0, 1.0))
precondition(replayed.text == "帮我打开浏览器")
replayed.update("帮我打开浏览器并搜索文档", utterance: "帮我打开浏览器并搜索文档", span: (0.0, 1.8))
precondition(replayed.text == "帮我打开浏览器 并搜索文档")

var untimed = SpeechTranscript()
untimed.update("打开浏", utterance: "打开浏", span: nil)
untimed.update("打开浏览器", utterance: "打开浏览器", span: nil)
precondition(untimed.text == "打开浏览器")
untimed.speechResumed()
untimed.update("打开浏览器。", utterance: "打开浏览器。", span: nil)
untimed.update("访问文档", utterance: "访问文档", span: nil)
precondition(untimed.text == "打开浏览器。 访问文档")
untimed.update("访问项目文档", utterance: "访问项目文档", span: (1.4, 2.0))
precondition(untimed.text == "打开浏览器。 访问项目文档")
untimed.commit()
untimed.update("", utterance: "", span: nil)
precondition(untimed.text == "打开浏览器。 访问项目文档")
`,
    );
    const source = resolve(
      import.meta.dirname,
      "../../apps/desktop/src-tauri/src/voice/transcript.swift",
    );
    const build = spawnSync("xcrun", ["swiftc", source, main, "-o", executable], {
      encoding: "utf8",
      timeout: 45_000,
    });
    assert.equal(build.status, 0, build.stderr || String(build.error));
    const result = spawnSync(executable, { cwd: directory, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
  },
);
