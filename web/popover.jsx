import { h } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

// Follow the trigger across scroll containers without clipping inside a feed,
// a workflow column or the issue dialog. Keep focus in the surrounding dialog.
export function Popover({
  anchor,
  close,
  children,
  className = "",
  above,
  alignRight,
  ...props
}) {
  const ref = useRef();
  const dismiss = useRef();
  dismiss.current = close;
  useLayoutEffect(() => {
    const popup = ref.current;
    const position = () => {
      if (!anchor?.isConnected) return dismiss.current();
      const rect = anchor.getBoundingClientRect();
      const width = popup.offsetWidth,
        height = popup.offsetHeight;
      const x = alignRight ? rect.right - width : rect.left;
      const flip =
        above ||
        (rect.bottom + height + 12 > innerHeight && rect.top > innerHeight - rect.bottom);
      const y = flip ? rect.top - height - 5 : rect.bottom + 5;
      popup.style.left = Math.max(8, Math.min(x, innerWidth - width - 8)) + "px";
      popup.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + "px";
    };
    const outside = (e) => {
      if (!popup.contains(e.target) && !anchor.contains(e.target)) dismiss.current();
    };
    const escape = (e) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      dismiss.current();
      anchor.focus({ preventScroll: true });
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    observer.observe(anchor);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [anchor, above, alignRight]);
  return (
    <div ref={ref} class={"floating-menu " + className} {...props}>
      {children}
    </div>
  );
}
