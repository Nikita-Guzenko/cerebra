import { useEffect, useRef } from "react";

/** Keeps keyboard focus on a visible control when the header is hidden or restored. */
export function useFocusMode(paneRowVisible: boolean) {
  const focusMode = !paneRowVisible;
  const focusButtonRef = useRef<HTMLButtonElement>(null);
  const focusRestoreRef = useRef<HTMLButtonElement>(null);
  const previousFocusMode = useRef(focusMode);
  useEffect(() => {
    if (previousFocusMode.current === focusMode) return;
    previousFocusMode.current = focusMode;
    const target = focusMode
      ? focusRestoreRef.current
      : (focusButtonRef.current ?? document.querySelector<HTMLButtonElement>(".header-more-button"));
    target?.focus({ preventScroll: true });
  }, [focusMode]);
  return { focusMode, focusButtonRef, focusRestoreRef };
}
