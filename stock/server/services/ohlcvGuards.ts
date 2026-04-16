export type OhlcvCandidate = {
  symbol: string;
  ts: string | number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

export type OhlcvValidationResult = {
  ok: boolean;
  reason?: string;
};

const MAX_PRICE = 1_000_000;
const MAX_DAILY_RANGE_RATIO = 8;
const MAX_OPEN_CLOSE_GAP_RATIO = 4;
const MAX_VOLUME = 10_000_000_000_000;

export function validateOhlcvRow(row: OhlcvCandidate): OhlcvValidationResult {
  const values = [row.o, row.h, row.l, row.c, row.v];
  if (values.some(value => !Number.isFinite(value))) {
    return { ok: false, reason: 'non-finite-value' };
  }

  if (row.o <= 0 || row.h <= 0 || row.l <= 0 || row.c <= 0) {
    return { ok: false, reason: 'non-positive-price' };
  }

  if (row.v < 0) {
    return { ok: false, reason: 'negative-volume' };
  }

  if (row.h < row.l || row.o < row.l || row.o > row.h || row.c < row.l || row.c > row.h) {
    return { ok: false, reason: 'invalid-ohcl-range' };
  }

  if ([row.o, row.h, row.l, row.c].some(value => value > MAX_PRICE)) {
    return { ok: false, reason: 'price-above-threshold' };
  }

  if (row.v > MAX_VOLUME) {
    return { ok: false, reason: 'volume-above-threshold' };
  }

  const lowSafe = Math.max(row.l, 0.000001);
  const rangeRatio = row.h / lowSafe;
  if (rangeRatio > MAX_DAILY_RANGE_RATIO) {
    return { ok: false, reason: 'daily-range-too-wide' };
  }

  const openCloseLow = Math.max(Math.min(row.o, row.c), 0.000001);
  const openCloseHigh = Math.max(row.o, row.c);
  if ((openCloseHigh / openCloseLow) > MAX_OPEN_CLOSE_GAP_RATIO) {
    return { ok: false, reason: 'open-close-gap-too-wide' };
  }

  if (row.v === 0 && row.c > 100_000) {
    return { ok: false, reason: 'zero-volume-extreme-price' };
  }

  return { ok: true };
}

export function filterValidOhlcvRows<T extends OhlcvCandidate>(rows: T[]): { valid: T[]; invalid: Array<T & { invalidReason: string }> } {
  const valid: T[] = [];
  const invalid: Array<T & { invalidReason: string }> = [];

  for (const row of rows) {
    const result = validateOhlcvRow(row);
    if (result.ok) {
      valid.push(row);
    } else {
      invalid.push({ ...row, invalidReason: result.reason ?? 'unknown' });
    }
  }

  return { valid, invalid };
}
