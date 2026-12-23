import type Decimal from "decimal.js";
import { chartTicks, type Bar } from "@/modules/product-summary/rules";
import { plainQuantity } from "@/modules/stock-reports/rules";

const HEIGHT = 190;
/** Few enough names under the bars to be read on a phone. */
const NAMES = 6;

/**
 * Net quantity as one bar for each day, month or year. Drawn with plain boxes, and passed over by
 * screen readers: the table under it says the same in figures. Pointing at a bar says its own.
 */
export function NetChart({ bars, unit, title }: { bars: readonly Bar[]; unit: string; title: string }) {
  const ticks = chartTicks(bars.map((bar) => bar.net));
  const [low, high] = [ticks[0], ticks[ticks.length - 1]];
  // Heights on the page, as a share of the plot; the only numbers an amount becomes here.
  const share = (value: Decimal) => value.div(high.minus(low)).times(100).toNumber();
  const at = (value: Decimal) => share(value.minus(low));
  const zero = at(ticks.find((tick) => tick.isZero())!);
  const every = Math.ceil(bars.length / NAMES);
  // With more bars than names, a name starts at its bar and runs under the ones after it, where there is room.
  const crowded = bars.length > NAMES;
  return (
    <figure aria-label={title} className="mb-5">
      <figcaption className="mb-3 text-sm text-muted-foreground">{title}</figcaption>
      <div className="flex">
        <div aria-hidden="true" className="relative mr-2 text-right text-xs text-muted-foreground" style={{ height: HEIGHT }}>
          {/* The widest name holds the column open. */}
          <span className="invisible block h-0">{ticks.map(plainQuantity).reduce((a, b) => (b.length > a.length ? b : a))}</span>
          {ticks.map((tick) => (
            <span key={tick.toFixed()} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${at(tick)}%` }}>
              {plainQuantity(tick)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden pb-6" data-testid="net-chart">
          {/* Many bars scroll sideways on the screen; paper cannot, so there they are drawn thinner. */}
          <div className="relative print:min-w-0!" style={{ height: HEIGHT, minWidth: bars.length > 60 ? bars.length * 6 : undefined }}>
            {ticks.map((tick) => (
              <span key={tick.toFixed()} aria-hidden="true" className={`absolute inset-x-0 border-t ${tick.isZero() ? "border-input" : "border-border"}`} style={{ bottom: `${at(tick)}%` }} />
            ))}
            <ul aria-hidden="true" className="absolute inset-0 flex">
              {bars.map((bar, index) => (
                <li key={bar.key} data-bar={bar.key} className="group relative min-w-0 flex-1 hover:bg-muted/70">
                  <span
                    className={`absolute left-1/2 w-[max(60%,calc(100%-2px))] max-w-6 -translate-x-1/2 bg-chart-1 print:[print-color-adjust:exact] ${bar.net.isNegative() ? "rounded-b" : "rounded-t"}`}
                    style={{ bottom: `${bar.net.isNegative() ? at(bar.net) : zero}%`, height: `${share(bar.net.abs())}%` }}
                  />
                  <span className={`absolute top-0 z-10 hidden rounded-lg border bg-card px-2 py-1 text-xs whitespace-nowrap shadow-md group-hover:block ${index * 2 < bars.length ? "left-0" : "right-0"}`}>
                    <strong>
                      {plainQuantity(bar.net)} {unit}
                    </strong>{" "}
                    <span className="text-muted-foreground">{bar.label}</span>
                  </span>
                  {index % every === 0 && (!crowded || index + every <= bars.length) ? (
                    <span className={`absolute top-full mt-1.5 text-xs whitespace-nowrap text-muted-foreground ${crowded ? "left-0" : "left-1/2 -translate-x-1/2"}`}>
                      {bar.short}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </figure>
  );
}
