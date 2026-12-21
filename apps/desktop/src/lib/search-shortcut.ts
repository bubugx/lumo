/** Two clean Shift taps; shortcuts, typing, repeats, composition and focus loss reset the gesture. */
export function listenForSearchShortcut(target: Window, open: () => void, includeChord = true) {
  let pressed = false,
    clean = false,
    previous = -Infinity,
    started = 0;
  const reset = () => {
    pressed = false;
    clean = false;
    previous = -Infinity;
  };
  const down = (event: KeyboardEvent) => {
    if (event.isComposing) {
      reset();
      return;
    }
    if (
      includeChord &&
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === "k" &&
      !event.repeat
    ) {
      event.preventDefault();
      reset();
      open();
      return;
    }
    if (event.key !== "Shift" || event.metaKey || event.ctrlKey || event.altKey) {
      reset();
      return;
    }
    if (event.repeat || pressed) {
      clean = false;
      previous = -Infinity;
      return;
    }
    pressed = true;
    clean = true;
    started = event.timeStamp;
  };
  const up = (event: KeyboardEvent) => {
    if (
      event.key !== "Shift" ||
      !pressed ||
      !clean ||
      event.isComposing ||
      event.timeStamp - started > 300
    ) {
      reset();
      return;
    }
    pressed = false;
    clean = false;
    if (event.timeStamp - previous <= 400) {
      previous = -Infinity;
      open();
    } else previous = event.timeStamp;
  };
  target.addEventListener("keydown", down, { capture: true });
  target.addEventListener("keyup", up, { capture: true });
  target.addEventListener("blur", reset);
  target.addEventListener("pointerdown", reset, { capture: true });
  return () => {
    target.removeEventListener("keydown", down, { capture: true });
    target.removeEventListener("keyup", up, { capture: true });
    target.removeEventListener("blur", reset);
    target.removeEventListener("pointerdown", reset, { capture: true });
  };
}
