import type { Status } from "./types";
import type { LumoMotionState } from "@lumo/protocol/lumo";
export type CompanionState = Status | LumoMotionState;
export function companionPose(state: CompanionState, t: number, reduced = false) {
  const wave = reduced ? 0 : Math.sin(t * 1.6);
  const pose = {
    x: 0,
    y: wave * 0.028,
    rx: 0,
    ry: 0,
    rz: 0,
    left: 0,
    leftX: 0,
    leftZ: 0,
    leftY: 0,
    right: 0,
    rightX: 0,
    rightZ: 0,
    eyeX: 0,
    eyeY: 0,
    eyeScale: 1,
    eyeTilt: 0,
    hat: 0,
  };
  if (state === "thinking") {
    // Keep the existing mitten silhouette relaxed; the face and thought trail
    // carry the expression rather than twisting the whole arm across the face.
    Object.assign(pose, {
      rx: -0.025,
      ry: -0.04,
      rz: -0.045,
      left: -0.12,
      leftX: -0.08,
      right: -0.1,
      rightZ: 0.025,
      eyeX: -0.025,
      eyeY: 0.034,
      eyeScale: 0.54,
      eyeTilt: 0.05,
      hat: 0.025,
    });
    if (!reduced) {
      pose.rz += Math.sin(t * 0.7) * 0.009;
      pose.eyeX += Math.sin(t * 0.6) * 0.008;
    }
  } else if (state === "approval") {
    // Palm offered toward the viewer and wand held up; the body stays still rather than nodding.
    Object.assign(pose, {
      rx: -0.06,
      ry: 0.04,
      rz: 0.035,
      left: -0.65,
      leftX: -0.35,
      leftZ: 0.28,
      right: 0.06,
      rightZ: 0.1,
      eyeScale: 1.12,
      eyeY: 0.01,
      eyeTilt: -0.08,
      hat: -0.015,
    });
    if (!reduced) pose.left += Math.sin(t * 2.1) * 0.075;
  } else if (state === "running") {
    const stride = reduced ? 0 : Math.sin(t * 9);
    Object.assign(pose, {
      x: stride * 0.027,
      y: reduced ? 0 : Math.abs(Math.sin(t * 9)) * 0.09,
      rx: 0.12,
      ry: stride * 0.06,
      rz: stride * 0.045,
      left: -0.2 + stride * 0.24,
      leftX: stride * 0.38,
      leftZ: 0.05,
      right: 0.12 - stride * 0.2,
      rightX: -stride * 0.26,
      eyeScale: 0.82,
      hat: -stride * 0.045,
    });
  } else if (state === "queued") {
    Object.assign(pose, {
      y: wave * 0.012,
      ry: 0.035,
      rz: -0.025,
      left: -0.08,
      right: -0.13,
      eyeY: 0.015,
      eyeScale: 0.9,
      hat: 0.015,
    });
  } else if (state === "paused" || state === "cancelled" || state === "stopping") {
    Object.assign(pose, {
      y: 0,
      rx: 0.025,
      left: -0.08,
      right: -0.2,
      eyeScale: 0.72,
      eyeY: -0.008,
      hat: 0.012,
    });
  } else if (state === "error") {
    Object.assign(pose, {
      y: 0,
      rx: -0.015,
      rz: -0.045,
      left: -0.22,
      right: -0.23,
      eyeScale: 0.85,
      eyeTilt: 0.12,
      eyeY: -0.016,
      hat: 0.04,
    });
  } else if (state === "completed") {
    Object.assign(pose, { y: wave * 0.04, left: -0.36, right: 0.16, eyeScale: 0.83, eyeY: 0.025 });
  }
  return pose;
}
