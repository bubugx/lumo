export function isMermaid(source: string, language = "") {
  return (
    language.toLowerCase() === "mermaid" ||
    (!language &&
      /^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline|gitGraph|journey|quadrantChart)\b/.test(
        source,
      ))
  );
}
