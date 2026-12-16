/** True when the keyboard has nowhere to be: nothing has the focus, or what had it was removed or disabled. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement || !active.isConnected) return true;
  return 'disabled' in active && active.disabled === true;
}

/** True when the last thing the person did was a mouse or a touch, not a key. */
let pointerDriven = false;

/** Starts to note what kind of input the person used last; the returned function stops it. */
export function trackInputKind(): () => void {
  const pointer = () => (pointerDriven = true);
  const keyboard = () => (pointerDriven = false);
  document.addEventListener('pointerdown', pointer, true);
  document.addEventListener('keydown', keyboard, true);
  return () => {
    document.removeEventListener('pointerdown', pointer, true);
    document.removeEventListener('keydown', keyboard, true);
  };
}

export function isInView(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= window.innerHeight;
}

/**
 * The one focus rule of the page: focus moves only when it was really lost, never away from what a person has chosen.
 * After a key the page is scrolled only when the target is off screen, because a focus nobody can see is no better than
 * none. After a mouse or a touch it is never scrolled: the person is looking at something, and a page that moves under
 * a finger is worse than a focus that cannot be seen.
 */
export function focusIfLost(target: HTMLElement | null | undefined): void {
  if (!target || !focusIsLost()) return;
  target.focus({ preventScroll: pointerDriven || isInView(target) });
}

/** True when an element can take the focus now: it is on the page and not disabled. */
export function canTakeFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return !!element && element.isConnected && !('disabled' in element && element.disabled === true);
}

/** Like `focusIfLost`, but takes the first of several places that can take the focus, in order. */
export function focusFirstUsable(candidates: readonly (HTMLElement | null | undefined)[]): void {
  focusIfLost(candidates.find(canTakeFocus));
}
