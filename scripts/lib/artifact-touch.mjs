// Chromium's touch input crosses sandboxed frames and exercises actual scrolling.
const sessions = new WeakMap();
export async function waitForArtifactPreview(page) {
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="mobile-artifact-preview"]');
    if (!node) return false;
    const bounds = node.getBoundingClientRect();
    if (bounds.top < -1 || bounds.bottom > innerHeight + 1) return false;
    for (let parent = node; parent; parent = parent.parentElement)
      if (
        Number(getComputedStyle(parent).opacity) < 1 ||
        parent.getAnimations().some((animation) => animation.playState === "running")
      )
        return false;
    return true;
  });
}

export async function artifactTouch(page, { x, y, dx, dy = 0, fingers = 1 }) {
  await waitForArtifactPreview(page);
  let session = sessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  let onDetach;
  // Removing a sandboxed frame during touchend can drop Chromium's input receipt.
  const frameRemoved = new Promise((resolve) => {
    onDetach = (frame) => {
      if (frame !== page.mainFrame()) resolve();
    };
    page.on("framedetached", onDetach);
  });
  const send = async (params) => {
    let timer;
    try {
      return await Promise.race([
        session.send("Input.dispatchTouchEvent", params),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error(`Touch input timed out: ${params.type}`)), 5000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const points = (progress) =>
    Array.from({ length: fingers }, (_, index) => ({
      x: x + dx * progress + index * 35,
      y: y + dy * progress + index * 35,
      id: index + 1,
    }));
  try {
    await send({ type: "touchStart", touchPoints: points(0) });
    for (let step = 1; step <= 6; step++) {
      await send({
        type: "touchMove",
        touchPoints: points(step / 6),
      });
      await page.waitForTimeout(16);
    }
    await Promise.race([send({ type: "touchEnd", touchPoints: [] }), frameRemoved]);
  } finally {
    page.off("framedetached", onDetach);
  }
}
