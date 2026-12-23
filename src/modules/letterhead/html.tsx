import { cn } from "@/lib/utils";
import { contactLines, letterheadFor, numberLines, paletteFor, type Letterhead } from "./rules";

// The top of every printed page. Plain markup with no server code in it, so that the live preview
// in Settings draws the very same. PDFs draw it with ./pdf.tsx. The colours are the company's, so
// they are given as styles; `print-color-adjust` keeps them when the browser prints.

/** A company's pictures by the address each is served at. */
export type PictureUrls = { logoUrl: string | null; pictureUrl: string | null };

/* eslint-disable @next/next/no-img-element -- the pictures are served per session by /branding, not static assets */

export function LetterheadHtml({ letterhead, pictures, showProduct = false }: { letterhead: Letterhead; pictures: PictureUrls; showProduct?: boolean }) {
  const variant = letterheadFor(letterhead.template);
  const colours = paletteFor(letterhead.template, letterhead.accent);
  const centred = variant === "classic";
  const contact = contactLines(letterhead);
  const numbers = numberLines(letterhead);
  const right = pictures.pictureUrl !== null || numbers.length > 0 || showProduct;
  return (
    <div className="@container">
      <header data-testid="print-header" className="flex items-center gap-5 border-b-2 pb-4 @max-lg:flex-wrap @max-lg:gap-3" style={{ borderColor: colours.ink }}>
        {pictures.logoUrl ? <img src={pictures.logoUrl} alt="" className="h-[70px] w-auto max-w-44 flex-none object-contain @max-lg:h-12 @max-lg:max-w-28" /> : null}
        <div className={cn("min-w-0 flex-1", centred && "text-center")}>
          <p
            className={cn("font-bold tracking-tight [overflow-wrap:anywhere]", letterhead.companyName.length > 70 ? "text-base" : letterhead.companyName.length > 36 ? "text-xl @max-lg:text-lg" : "text-2xl @max-lg:text-xl")}
            style={{ color: colours.ink, lineHeight: 1.2 }}
          >
            {letterhead.companyName}
          </p>
          {contact.map((line, index) => (
            <p key={index} className="mt-0.5 text-xs text-[#444] [overflow-wrap:anywhere]">
              {line}
            </p>
          ))}
        </div>
        {right ? (
          <div className="flex max-w-56 flex-none flex-col items-end text-right @max-lg:max-w-full @max-lg:basis-full @max-lg:flex-row @max-lg:flex-wrap @max-lg:items-center @max-lg:gap-x-4">
            {pictures.pictureUrl ? <img src={pictures.pictureUrl} alt="" data-testid="print-picture" className="size-[70px] object-contain @max-lg:size-14" /> : null}
            {numbers.map((line) => (
              <p key={line} className="mt-0.5 text-xs whitespace-nowrap text-[#444]">
                {line}
              </p>
            ))}
            {showProduct ? <p className="mt-0.5 text-xs text-muted-foreground">{letterhead.productName}</p> : null}
          </div>
        ) : null}
      </header>
    </div>
  );
}
