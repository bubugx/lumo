import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseMarkdown } from '../src/lib/markdown-parser';
import { renderParsedMarkdown } from '../src/components/MessageMarkdown';
import { MarkdownCache } from '../src/lib/markdown-cache';

it('keeps GFM, code, safe URLs and literal raw HTML when parsing outside React',()=>{
 const tree=parseMarkdown('**重点**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n- [x] 完成\n\n```ts\nconst x = "<script>";\n```\n\n[安全](https://example.com) [危险](javascript:alert) ![危险图](javascript:alert)\n\n<script>alert(1)</script>');
 const html=renderToStaticMarkup(renderParsedMarkdown(tree,false));
 expect(html).toContain('<strong>重点</strong>');expect(html).toContain('<table>');expect(html).toContain('type="checkbox"');expect(html).toContain('language-ts');
 expect(html).not.toContain('href="javascript:');expect(html).not.toContain('src="javascript:');expect(html).not.toContain('<script>');expect(html).toContain('&lt;script&gt;');
 expect(renderParsedMarkdown(tree,false)).toBe(renderParsedMarkdown(tree,false));
 const remote=renderToStaticMarkup(renderParsedMarkdown(parseMarkdown('[本地](report.html) [远程](https://example.com)'),true));
 expect(remote).not.toContain('href="report.html"');expect(remote).toContain('https://example.com');
 expect(renderToStaticMarkup(renderParsedMarkdown(parseMarkdown('服务地址：http://127.0.0.1:1430/'),false))).toContain('href="http://127.0.0.1:1430/"');
});

const workers: FakeWorker[]=[];
class FakeWorker {
 onmessage?: (event: {data: unknown})=>void;
 onerror?:()=>void;
 sent: {id:number;text:string}[]=[];
 constructor(){workers.push(this);}
 postMessage(value:{id:number;text:string}) {this.sent.push(value);}
 finish(){const value=this.sent.at(-1)!;this.onmessage?.({data:{id:value.id,tree:parseMarkdown(value.text),bytes:100}});}
 terminate(){}
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();workers.length=0;});
it('coalesces obsolete streaming revisions and reuses cached parses across remounts',()=>{
 vi.useFakeTimers();vi.stubGlobal('Worker',FakeWorker);
 const cache=new MarkdownCache();
 const stop=cache.subscribe('old revision',()=>{});stop();
 const notify=vi.fn(),leave=cache.subscribe('latest revision',notify);
 vi.runOnlyPendingTimers();expect(workers[0].sent.map(v=>v.text)).toEqual(['latest revision']);
 workers[0].finish();expect(notify).toHaveBeenCalledOnce();const root=cache.read('latest revision');expect(root).toBeDefined();leave();
 cache.subscribe('latest revision',()=>{});vi.runOnlyPendingTimers();expect(workers[0].sent).toHaveLength(1);expect(cache.read('latest revision')).toBe(root);
});
it('bounds inactive parse history and keeps complete text readable if workers fail',()=>{
 vi.useFakeTimers();vi.stubGlobal('Worker',FakeWorker);const cache=new MarkdownCache(1024,2);
 for(const text of ['one','two','three']) {const leave=cache.subscribe(text,()=>{});vi.runOnlyPendingTimers();workers[0].finish();leave();}
 expect(cache.read('one')).toBeUndefined();expect(cache.read('three')).toBeDefined();
 cache.subscribe('new message',()=>{});vi.runOnlyPendingTimers();workers[0].onerror?.();expect(cache.read('new message')).toBeUndefined();
 cache.subscribe('complete fallback',()=>{});vi.runOnlyPendingTimers();expect(workers).toHaveLength(1);
});
