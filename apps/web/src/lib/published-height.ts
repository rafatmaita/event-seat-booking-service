import { useEffect, type RefObject } from 'react';

/**
 * Keeps the height of a panel in a CSS variable on the page while `active`, so that the page can leave room for a panel
 * that floats above it: whatever the panel holds, nothing ends up hidden under it.
 */
export function usePublishedHeight(panel: RefObject<HTMLElement | null>, variable: `--${string}`, active = true): void {
  useEffect(() => {
    const element = panel.current;
    if (!active || !element) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(variable, `${Math.ceil(element.getBoundingClientRect().height)}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty(variable);
    };
  }, [panel, variable, active]);
}
