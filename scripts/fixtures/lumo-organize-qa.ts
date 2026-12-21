async function verifyOrganize({ state, until, check, project, ambiguousDirectory, managerId }) {
  const overlap = {
    id: "qa-overlap-project",
    name: "重叠目录项目",
    path: ambiguousDirectory,
    roots: [{ id: "qa-overlap-root", name: "重叠目录", path: ambiguousDirectory }],
  };
  state().update({ workspaces: [...state().workspaces, overlap] });
  const unique = state().newSession("single", "", { activate: false });
  const ambiguous = state().newSession("single", "", { activate: false });
  const now = Date.now();
  state().update({
    sessions: state().sessions.map((session) => {
      if (session.id === unique.id)
        return {
          ...session,
          name: "散落 · 登录修复",
          renamed: true,
          workspaceId: "",
          workspaceIds: [],
          directory: project,
          projectDirectories: [],
          messages: [
            {
              id: `${unique.id}-message`,
              role: "user",
              name: "你",
              time: now,
              blocks: [{ id: `${unique.id}-block`, type: "text", text: "修复登录回跳并验证" }],
            },
          ],
        };
      if (session.id === ambiguous.id)
        return {
          ...session,
          name: "散落 · 待确认",
          renamed: true,
          workspaceId: "",
          workspaceIds: [],
          directory: ambiguousDirectory,
          projectDirectories: [],
          messages: [
            {
              id: `${ambiguous.id}-message`,
              role: "user",
              name: "你",
              time: now + 1,
              blocks: [{ id: `${ambiguous.id}-block`, type: "text", text: "检查目录归属" }],
            },
          ],
        };
      return session;
    }),
  });
  await state().save();

  await state().send(
    "ORGANIZE_LUMO：请整理最近散落的会话，关联唯一匹配的仓库并重命名，然后创建一条正式任务继续验证。",
  );
  await until(
    () =>
      state()
        .sessions.find((session) => session.id === managerId)
        ?.messages.some((message) =>
          message.blocks.some((block) => block.text?.includes("ORGANIZE_LUMO_OK")),
        ),
    "管家完成散落会话整理",
  );
  return {
    passed: true,
    uniqueSessionId: unique.id,
    ambiguousSessionId: ambiguous.id,
    managerId,
    directCaretakerOrganization: true,
  };
}
