import type { DeepPartial, ChartOptions } from 'lightweight-charts';

/** Resolves a token to a colour that a canvas understands. */
export function readColor(name: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}
export const fade = (color: string, alpha: number) =>
  color.replace(/^rgb\((.*)\)$/, `rgba($1, ${alpha})`);

/** Options every chart starts from. */
export const BASE_OPTIONS = {
  autoSize: true,
  layout: {
    background: { color: 'transparent' },
    fontFamily: "'Geist Variable', system-ui, sans-serif",
    fontSize: 11,
    // Required by the licence of the library.
    attributionLogo: true,
  },
  rightPriceScale: { borderVisible: false, entireTextOnly: true },
  timeScale: { borderVisible: false },
} satisfies DeepPartial<ChartOptions>;

/** Colours of the frame around the data, read again when the theme changes. */
export function frameOptions(): DeepPartial<ChartOptions> {
  const text = readColor('--ink-3');
  const label = readColor('--ink-2');
  const line = readColor('--line');
  return {
    layout: {
      textColor: text,
      panes: { separatorColor: line, separatorHoverColor: line },
    },
    grid: {
      vertLines: { visible: false },
      horzLines: { color: fade(line, 0.6) },
    },
    crosshair: {
      vertLine: { color: text, labelBackgroundColor: label },
      horzLine: { color: text, labelBackgroundColor: label },
    },
  };
}
