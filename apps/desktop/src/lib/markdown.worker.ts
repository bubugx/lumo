import { parseMarkdown } from "./markdown-parser";

const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<{ id: number; text: string }>) => void;
  postMessage: (value: unknown) => void;
};
worker.onmessage = ({ data }) => {
  try {
    const tree = parseMarkdown(data.text);
    worker.postMessage({
      id: data.id,
      tree,
      bytes: data.text.length * 2 + JSON.stringify(tree).length * 2,
    });
  } catch {
    worker.postMessage({ id: data.id, failed: true });
  }
};
