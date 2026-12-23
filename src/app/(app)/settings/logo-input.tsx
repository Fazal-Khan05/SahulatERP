"use client";

import { useEffect, useRef, useState } from "react";
import { pictureColour } from "@/lib/picture-colour";

/** The logo's file, with the colour found in it sent beside it for printed documents. */
export function LogoInput() {
  const [colour, setColour] = useState("");
  const box = useRef<HTMLInputElement>(null);
  async function read() {
    const file = box.current?.files?.[0];
    const address = file ? URL.createObjectURL(file) : null;
    const found = address ? await pictureColour(address) : null;
    if (address) URL.revokeObjectURL(address);
    // Another file may have been chosen while this one was read.
    if (box.current?.files?.[0] === file) setColour(found ?? "");
  }
  // A file chosen before the page was ready to notice.
  useEffect(() => {
    if (box.current?.files?.length) void read();
  }, []);
  return (
    <>
      <input
        ref={box}
        id="logo"
        name="logo"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={() => {
          setColour("");
          void read();
        }}
        className="text-sm file:mr-3 file:rounded-lg file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm file:font-semibold"
      />
      <input type="hidden" name="logoAccent" value={colour} />
    </>
  );
}
