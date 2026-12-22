/**
 * Размер экрана в пикселях по размеру в DIP и масштабу. Chromium округляет размер в DIP вверх, поэтому обратное
 * умножение даёт на 1–2 пикселя больше настоящего (2560×1600 при 150% — 2561×1601): берём чётное число не больше него.
 */
export function physicalSize(size: { width: number; height: number }, scaleFactor: number): { width: number; height: number } {
  const px = (v: number): number => Math.floor(v * scaleFactor + 1e-6) & ~1
  return { width: px(size.width), height: px(size.height) }
}
