"use client";

import { useEffect, useRef, useState } from "react";

const MM = 25.4 / 96;

/**
 * Tells the browser how long the paper of a till roll is: 80 mm wide and as long as what is on
 * it. CSS has no "as long as its content" for a printed page, so it is measured on the screen.
 */
export function RollSize({ children }: { children: React.ReactNode }) {
  const roll = useRef<HTMLDivElement>(null);
  const [length, setLength] = useState<number | null>(null);
  useEffect(() => {
    const element = roll.current;
    if (!element) return;
    // Again whenever it grows, as when the logo arrives.
    const watcher = new ResizeObserver(() => setLength(Math.ceil(element.getBoundingClientRect().height * MM) + 10));
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);
  return (
    <>
      <style>{`@page { size: 80mm ${length ?? 297}mm; margin: 4mm; }`}</style>
      <div ref={roll}>{children}</div>
    </>
  );
}
