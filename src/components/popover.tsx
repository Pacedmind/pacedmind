"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "./ui";

/**
 * Where to open: next to an element's box, or at a pointer position (context menu). `from` is the button that
 * opens and closes it: pressing it doesn't count as outside, so its own click can close what it opened.
 */
export type Anchor = { x: number; y: number; w?: number; h?: number; from?: Element };

export const anchorOf = (el: Element): Anchor => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

/**
 * A floating panel rendered into document.body, so scrolling containers (like the sidebar) can't clip it.
 * Opens to the right of the anchor, or above it (`above`, for the buttons at the foot of the sidebar), and stays
 * inside the viewport, scrolling when it is taller than the window (a phone). Closes on a click or touch outside,
 * Escape, resize or scroll.
 */
export function Popover({ anchor, onClose, children, width = 232, className, above = false }: {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  className?: string;
  above?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const h = ref.current?.offsetHeight ?? 0;
      const w = Math.min(width, window.innerWidth - 16);
      if (above) {
        // Its bottom edge just over the anchor, its left edge with the anchor's.
        const left = Math.max(8, Math.min(anchor.x, window.innerWidth - w - 8));
        setPos({ left, top: Math.max(8, anchor.y - h - 6), width: w, maxHeight: Math.max(120, anchor.y - 14) });
        return;
      }
      let left = anchor.x + (anchor.w ?? 0) + 6;
      if (left + w > window.innerWidth - 8) left = Math.max(8, anchor.x - w - 6);
      const top = Math.max(8, Math.min(anchor.y, window.innerHeight - h - 8));
      setPos({ left, top, width: w, maxHeight: window.innerHeight - 16 });
    };
    place();
    // Re-place when the content grows, e.g. an expanded submenu near the bottom of the window.
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [anchor, width, above]);

  useEffect(() => {
    // Pointer, not mouse: Safari on a phone sends no mouse events for a tap on something that isn't clickable.
    const onDown = (e: PointerEvent) => {
      if (anchor.from?.contains(e.target as Node)) return;
      if (!ref.current?.contains(e.target as Node) && !(e.target instanceof Element && e.target.closest("[data-picker-popup]"))) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !(e.target instanceof Element && e.target.closest("[data-picker-popup]"))) onClose(); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose, anchor.from]);

  return createPortal(
    <div ref={ref} role="menu" style={{ width: pos?.width ?? width, left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxHeight: pos?.maxHeight }}
      className={cx("fixed z-[60] overflow-y-auto rounded-lg border border-line2 bg-raised p-1 shadow-[var(--shadow-popover)]", className)}>
      {children}
    </div>,
    document.body,
  );
}

const item = "flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-[12.5px] hover:bg-sel";

export function PopoverItem({ icon, children, onClick, danger, hint }: {
  icon?: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean; hint?: ReactNode;
}) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className={cx(item, danger ? "text-danger" : "text-fg2")}>
      {icon && <span className="flex w-4 shrink-0 justify-center text-mut">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="text-[11.5px] text-mut2">{hint}</span>}
    </button>
  );
}

/**
 * An item that opens a page. A link, so the sidebar's panel on a phone gets out of the way as for its own links;
 * not prefetched, since the menu is only open for a moment.
 */
export function PopoverLink({ icon, children, href, onClick }: { icon?: ReactNode; children: ReactNode; href: string; onClick: () => void }) {
  return (
    <Link href={href} prefetch={false} role="menuitem" onClick={onClick} className={cx(item, "text-fg2")}>
      {icon && <span className="flex w-4 shrink-0 justify-center text-mut">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </Link>
  );
}

export const PopoverSeparator = () => <div className="my-1 h-px bg-line2" />;

export function PopoverLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-1 pt-1.5 text-[11.5px] text-mut2">{children}</div>;
}
