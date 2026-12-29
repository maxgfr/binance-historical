const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2,
});
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export const formatCompact = (value: number): string => compact.format(value);
export const formatWhole = (value: number): string => whole.format(value);

/** "0.03207000" -> "0.03207": Binance pads every price to the same length. */
export const trimZeros = (value: string): string =>
  value.includes('.') ? value.replace(/\.?0+$/, '') : value;

export const decimals = (value: string): number =>
  trimZeros(value).split('.')[1]?.length ?? 0;

/** Same digits as Binance, with aligned decimals and nothing rounded. */
export function alignPrice(value: string, precision: number): string {
  const missing = precision - decimals(value);
  const text = trimZeros(value);
  if (missing <= 0) return text;
  return `${text}${text.includes('.') ? '' : '.'}${'0'.repeat(missing)}`;
}
export function formatPrice(value: number, precision: number): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}
/** Signed percentage; what rounds to zero carries no sign. */
export function formatChange(ratio: number, digits = 2): string {
  const percent = Number((ratio * 100).toFixed(digits));
  const sign = percent > 0 ? '+' : percent < 0 ? '−' : '';
  return `${sign}${formatPrice(Math.abs(percent), digits)}%`;
}
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1000)} kB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  return `${Math.floor(seconds / 3600)} h ${Math.ceil((seconds % 3600) / 60)} min`;
}
