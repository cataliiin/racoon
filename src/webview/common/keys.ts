/**
 * Shortcuts are commands of VS Code, so the user can change them there. It sees the
 * keys pressed in our pages too, and only has to know when they have the focus.
 */
export function reportFocus(report: (focused: boolean) => void): void {
  const set = (focused: boolean): void => {
    // Without the focus, the shortcuts go somewhere else, and the page has to show it.
    document.body.classList.toggle('focused', focused);
    report(focused);
  };
  window.addEventListener('focus', () => set(true));
  window.addEventListener('blur', () => set(false));
  set(document.hasFocus());
}

let held = false;
document.addEventListener('keydown', (event) => (held = event.repeat), true);
document.addEventListener('keyup', () => (held = false), true);

/** A key kept down must not decide about one block after another. */
export function isHeld(): boolean {
  return held;
}
