// Capture the production file workbench with a small, isolated demonstration project.
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "exports/lumo-next");
await fs.mkdir(path.join(out, "assets"), { recursive: true });
let source = await fs.readFile(path.join(root, "scripts/verify-editor-tools-ui.mjs"), "utf8");
source = source.slice(0, source.indexOf("await server.listen();"));
source = source.replace(
  'resolve("work/editor-tools-ui")',
  'resolve("exports/lumo-next/work/capture")',
);
source = source
  .replaceAll("example.ts", "task-inbox.ts")
  .replaceAll("first.ts", "workflow.ts")
  .replaceAll("skipped.ts", "app.ts")
  .replaceAll("last.ts", "types.ts")
  .replaceAll("sample.png", "README.md");
source = source.replace("diff:!new URLSearchParams(location.search).has('undo')", "diff:false");
source = source.replace(
  "const dock=useToolDock.getState();",
  "document.documentElement.dataset.theme='dark'; const dock=useToolDock.getState();",
);
source += `
await server.listen();
const browser=await chromium.launch({channel:'chrome',headless:true});
const errors=[];
try {
 const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto(server.resolvedUrls.local[0]+'?undo');
 await page.waitForFunction(()=>window.qaEditor?.getRawOptions().readOnly===false);
 await page.evaluate(()=>{
  window.qaEditor.updateOptions({fontSize:19,lineHeight:31,minimap:{enabled:false},padding:{top:24}});
  window.qaEditor.setValue('// Lumo · 从任务接收到确认执行\\n\\nexport interface TaskDraft {\\n  title: string;\\n  instruction: string;\\n  projectId: string;\\n}\\n\\nexport async function startTask(draft: TaskDraft) {\\n  const session = await createSession({\\n    title: draft.title,\\n    instruction: draft.instruction,\\n    projectId: draft.projectId,\\n  });\\n\\n  return session;\\n}\\n');
 });
 await page.getByRole('button',{name:'保存文件',exact:true}).click();
 await page.waitForTimeout(250);
 await page.screenshot({path:${JSON.stringify(path.join(out, "assets/editor-before.png"))}});
 await page.evaluate(()=>{
  const editor=window.qaEditor,model=editor.getModel();
  const line=model.getLinesContent().findIndex(x=>x.includes('return session;'))+1;
  editor.executeEdits('demo',[{range:{startLineNumber:line,startColumn:1,endLineNumber:line,endColumn:1},text:'  // 保留来源记录，方便追踪任务结果\\n  await linkTaskSource(session.id, draft);\\n\\n'}]);
  editor.setPosition({lineNumber:line+1,column:43});
  editor.focus();
 });
 await page.screenshot({path:${JSON.stringify(path.join(out, "assets/editor-edit.png"))}});
 await page.getByRole('button',{name:'保存文件',exact:true}).click();
 await page.waitForTimeout(150);
 await page.screenshot({path:${JSON.stringify(path.join(out, "assets/editor-saved.png"))}});
 assert.equal(errors.length,0,errors.join('\\n'));
 console.log('Production workbench captured; edit and save verified.');
} finally {await browser.close();await server.close();}
`;
const generated = path.join(out, "work/capture-scene.mjs");
await fs.mkdir(path.dirname(generated), { recursive: true });
await fs.writeFile(generated, source);
// Keep module resolution on the existing workspace dependencies.
const proc = spawn(process.execPath, [generated], { cwd: root, stdio: "inherit" });
await new Promise((resolve, reject) => {
  proc.on("error", reject);
  proc.on("exit", (code) => (code === 0 ? resolve() : reject(Error(`capture exited ${code}`))));
});
