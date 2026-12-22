export function fixtureCurrentPrompt(prompt) {
  // Historical task notes can contain the markers used to drive earlier fixture turns.
  return prompt
    .replace(/\n\n\[Lumo 当前任务记录摘要\]\n[\s\S]*?(?=\n\n|$)/g, "")
    .replaceAll("\\_", "_");
}
