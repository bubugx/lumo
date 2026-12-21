import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// Exercise the real navigation and record the first frames after the click.
// A screenshot after navigation settles misses the layout shift this guards.
export async function verifyConversationTabLayout(page, output, { overviewOnly = false } = {}) {
  const evidence = { passed: false, checks: [], frames: [] };
  try {
    await page.evaluate(() => {
      const hub = window.__qa.hub;
      const base = hub.getState().sessions[0];
      const messages = Array.from({ length: 121 }, (_, index) => ({
        id: `tab-layout-${index}`,
        role: index % 2 ? "user" : "assistant",
        name: index % 2 ? "你" : "Codex",
        time: 1000 + index,
        status: "completed",
        runId: `tab-run-${index}`,
        blocks: [
          {
            id: `tab-text-${index}`,
            type: "text",
            text: `消息 ${index}\n\n` + "切回会话时保持消息与输入框的位置。".repeat(35),
          },
        ],
      }));
      window.__tabMessages = messages;
      hub.getState().update({
        page: "workbench",
        tool: null,
        petEnabled: false,
        activityFloatEnabled: true,
        sidebarCollapsed: false,
        activeSession: base.id,
        sessions: [{ ...base, status: "completed", messages }],
      });
    });
    await page.locator("#message-tab-layout-120").waitFor();

    const toggleOverview = async (label) => {
      const overview = page.getByRole("complementary", { name: "会话执行概览" });
      const toggle = page.getByRole("button", { name: "执行概览浮窗", exact: true });
      const readLayout = async () =>
        page.locator(".workbench").evaluate((workbench) => {
          const bounds = workbench.getBoundingClientRect();
          const geometry = (selector) => {
            const { left, width } = workbench.querySelector(selector).getBoundingClientRect();
            return { left, width };
          };
          const panel = workbench.querySelector(".execution-float").getBoundingClientRect();
          return {
            messages: geometry(".messages"),
            composer: geometry(".composer-wrap"),
            panelTop: panel.top - bounds.top,
            panelRight: bounds.right - panel.right,
          };
        });
      const visible = await overview.isVisible();
      const before = await readLayout();
      for (const open of [!visible, visible]) {
        await toggle.click();
        await overview.waitFor({ state: open ? "visible" : "hidden" });
        const after = await readLayout();
        for (const column of ["messages", "composer"]) {
          assert.deepEqual(after[column], before[column], `${label}: ${column} moved`);
        }
        if (open) {
          assert.equal(after.panelTop, 18, `${label}: overview top gap`);
          assert.equal(after.panelRight, 16, `${label}: overview right gap`);
        }
        evidence.checks.push({ label, open, before, after });
      }
      console.log(
        "PASS",
        label,
        JSON.stringify({ messages: before.messages, composer: before.composer }),
      );
    };

    const cycle = async ({ label, tab = "任务", resize, reading = false, background = false }) => {
      await page.evaluate(async () => {
        const panels = document.querySelectorAll(".session-sidebar-slot,.app-tools-layout");
        const animations = [...panels].flatMap((panel) => panel.getAnimations());
        await Promise.allSettled(animations.map((animation) => animation.finished));
      });
      const bottom = page.getByRole("button", { name: "滚动到最新消息", exact: true });
      if (!reading && (await bottom.isVisible())) {
        await bottom.click();
        await page.waitForTimeout(100);
      }
      if (reading) {
        await page
          .locator(".conversation-scroll")
          .first()
          .evaluate((node) => {
            node.scrollTop = node.scrollHeight * 0.65;
          });
        await page.waitForTimeout(100);
      }
      const before = await page.evaluate(() => {
        const viewport = document.querySelector(".conversation-scroll");
        const top = viewport.getBoundingClientRect().top;
        const row = [...viewport.querySelectorAll(".message")].find(
          (node) => node.getBoundingClientRect().bottom > top,
        );
        return {
          messageLeft: viewport.querySelector(".messages")?.getBoundingClientRect().left,
          composerLeft: document.querySelector(".composer-wrap").getBoundingClientRect().left,
          anchorId: row?.id,
          anchorOffset: row ? row.getBoundingClientRect().top - top : undefined,
          bottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight,
        };
      });
      await page
        .getByRole("navigation", { name: "主导航" })
        .getByRole("button", { name: tab, exact: true })
        .click();
      await page.waitForTimeout(100);
      if (resize) await page.setViewportSize(resize);
      if (background)
        await page.evaluate(() => {
          const hub = window.__qa.hub;
          const session = hub.getState().sessions[0];
          hub.setState({
            sessions: [
              {
                ...session,
                messages: session.messages.map((message, index) =>
                  index === 120
                    ? {
                        ...message,
                        blocks: [
                          {
                            ...message.blocks[0],
                            text: message.blocks[0].text + "\n\n后台继续输出。".repeat(60),
                          },
                        ],
                      }
                    : message,
                ),
              },
            ],
          });
        });
      await page.evaluate(
        ({ label, anchorId }) => {
          window.__tabFrames = [];
          const button = [...document.querySelectorAll(".navigation-rail > button")].find(
            (node) => node.getAttribute("aria-label") === "会话",
          );
          button.addEventListener(
            "click",
            () => {
              const sample = () => {
                const viewport = document.querySelector(".conversation-scroll");
                const row = anchorId && document.getElementById(anchorId);
                window.__tabFrames.push({
                  label,
                  messageLeft: viewport.querySelector(".messages")?.getBoundingClientRect().left,
                  composerLeft: document.querySelector(".composer-wrap").getBoundingClientRect()
                    .left,
                  anchorOffset: row
                    ? row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
                    : undefined,
                  bottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight,
                  padding: getComputedStyle(viewport.parentElement).paddingInlineEnd,
                  overviewVisible: !document.querySelector(".execution-float").hidden,
                });
                if (window.__tabFrames.length < 12) requestAnimationFrame(sample);
              };
              requestAnimationFrame(sample);
            },
            { once: true, capture: true },
          );
        },
        { label, anchorId: before.anchorId },
      );
      await page
        .getByRole("navigation", { name: "主导航" })
        .getByRole("button", { name: "会话", exact: true })
        .click();
      await page.waitForFunction(() => window.__tabFrames.length === 12);
      const frames = await page.evaluate(() => window.__tabFrames);
      evidence.frames.push(...frames);
      const settled = frames.at(-1);
      const position = resize ? settled : before;
      const messageShift = Math.max(
        ...frames.map((frame) => Math.abs((frame.messageLeft ?? 0) - (position.messageLeft ?? 0))),
      );
      const composerShift = Math.max(
        ...frames.map((frame) => Math.abs(frame.composerLeft - position.composerLeft)),
      );
      const verticalShift = reading
        ? Math.max(
            ...frames.map((frame) =>
              Math.abs((frame.anchorOffset ?? Infinity) - before.anchorOffset),
            ),
          )
        : Math.max(...frames.map((frame) => Math.abs(frame.bottom)));
      const check = { label, messageShift, composerShift, verticalShift, before, settled };
      evidence.checks.push(check);
      assert(
        messageShift <= 1 && composerShift <= 1,
        `${label}: horizontal movement ${JSON.stringify(check)}`,
      );
      assert(verticalShift <= 3, `${label}: scroll movement ${JSON.stringify(check)}`);
      console.log("PASS", label, JSON.stringify({ messageShift, composerShift, verticalShift }));
    };

    await page.setViewportSize({ width: 1440, height: 950 });
    await toggleOverview("1440px overview keeps conversation geometry");
    await page.setViewportSize({ width: 1100, height: 850 });
    await page.locator(".execution-float").waitFor({ state: "hidden" });
    await toggleOverview("1100px overview keeps conversation geometry");
    if (overviewOnly) {
      evidence.passed = true;
      return;
    }
    await page.setViewportSize({ width: 1728, height: 980 });
    for (const tab of ["任务", "定时任务", "工具配置", "设置"])
      await cycle({ label: `wide-${tab}`, tab });
    await cycle({ label: "wide-reading-with-background-output", reading: true, background: true });
    await page.getByRole("button", { name: "滚动到最新消息", exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 950 });
    await cycle({ label: "medium-overview" });
    await page.evaluate(() => window.__qa.hub.getState().update({ sidebarCollapsed: true }));
    await cycle({ label: "collapsed-sidebar" });
    await page.evaluate(() =>
      window.__qa.hub
        .getState()
        .update({ sidebarCollapsed: false, tool: "browser", toolWidth: 420 }),
    );
    await cycle({ label: "with-tool-panel" });
    await page.evaluate(() => window.__qa.hub.getState().update({ tool: null }));
    await page.setViewportSize({ width: 1100, height: 850 });
    await cycle({ label: "compact-auto-hidden" });
    await page.getByRole("button", { name: "执行概览浮窗", exact: true }).click();
    await cycle({ label: "compact-manually-opened" });
    await cycle({ label: "resize-hidden-compact-to-wide", resize: { width: 1728, height: 980 } });
    await cycle({ label: "resize-hidden-wide-to-compact", resize: { width: 1100, height: 850 } });
    await page.setViewportSize({ width: 1728, height: 980 });
    await page.evaluate(() => window.__qa.hub.getState().update({ activityFloatEnabled: false }));
    await cycle({ label: "overview-disabled" });
    await page.evaluate(() => {
      const hub = window.__qa.hub;
      hub.getState().update({ sessions: [{ ...hub.getState().sessions[0], messages: [] }] });
    });
    // The empty welcome page does not use the conversation's inner scroller.
    await cycle({ label: "empty-conversation", reading: false });
    await page.evaluate(() => {
      const hub = window.__qa.hub;
      hub.getState().update({
        activityFloatEnabled: true,
        sessions: [{ ...hub.getState().sessions[0], messages: window.__tabMessages }],
      });
      window.__qa.theme.getState().set({ mode: "dark" });
    });
    await cycle({ label: "dark-overview" });
    await page.screenshot({ path: join(output, "tab-layout-stable.png") });
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error);
    await page.screenshot({ path: join(output, "tab-layout-failed.png") });
    throw error;
  } finally {
    await writeFile(join(output, "tab-layout-result.json"), JSON.stringify(evidence, null, 2));
  }
}
