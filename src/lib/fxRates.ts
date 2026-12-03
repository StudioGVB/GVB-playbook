/**
 * Single source of truth for FX conversion rates across GVB Playbook.
 * All rates are expressed as `FROM_TO` multipliers (e.g. EUR_GBP = 0.85 means €1 = £0.85).
 * Includes major travel currencies (EUR, AUD, USD, THB, CHF, etc.) so overseas card
 * spending NEVER silently falls back to a 1:1 ratio with GBP.
 */
export const DEFAULT_FX_RATES: Record<string, number> = {
  // Core pairs
  AUD_GBP: 0.52,
  GBP_AUD: 1.92,
  EUR_GBP: 0.84,
  GBP_EUR: 1.19,
  USD_GBP: 0.78,
  GBP_USD: 1.28,

  // Common travel currencies -> GBP (1 unit of foreign currency in GBP)
  THB_GBP: 0.023,   // Thai Baht (~43.5 THB = £1)
  CHF_GBP: 0.89,    // Swiss Franc
  NZD_GBP: 0.46,    // New Zealand Dollar
  CAD_GBP: 0.56,    // Canadian Dollar
  SGD_GBP: 0.59,    // Singapore Dollar
  JPY_GBP: 0.0052,  // Japanese Yen (~192 JPY = £1)
  CZK_GBP: 0.033,   // Czech Koruna (~30 CZK = £1)
  PLN_GBP: 0.20,    // Polish Zloty (~5 PLN = £1)
  HUF_GBP: 0.0021,  // Hungarian Forint (~475 HUF = £1)
  SEK_GBP: 0.073,   // Swedish Krona
  NOK_GBP: 0.071,   // Norwegian Krone
  DKK_GBP: 0.113,   // Danish Krone
  IDR_GBP: 0.000049,// Indonesian Rupiah
  VND_GBP: 0.000031,// Vietnamese Dong
  MYR_GBP: 0.175,   // Malaysian Ringgit
  MXN_GBP: 0.039,   // Mexican Peso
  HKD_GBP: 0.10,    // Hong Kong Dollar
  KRW_GBP: 0.00056, // South Korean Won
  TRY_GBP: 0.022,   // Turkish Lira
  ZAR_GBP: 0.043,   // South African Rand
};

/**
 * Converts `amount` from `fromCurrency` into `toCurrency` using user-configured
 * rates merged on top of `DEFAULT_FX_RATES`. Supports direct lookup, inverse lookup,
 * and cross-conversion via GBP.
 */
export function convertCurrencyAmount(
  amount: number,
  fromCurrency: string | null | undefined,
  toCurrency: string = 'GBP',
  userRates?: Record<string, number> | null,
): number {
  if (!amount || !fromCurrency) return amount || 0;
  const from = fromCurrency.trim().toUpperCase();
  const to = (toCurrency || 'GBP').trim().toUpperCase();
  if (from === to) return amount;

  const rates: Record<string, number> = {
    ...DEFAULT_FX_RATES,
    ...(userRates || {}),
  };

  // 1. Direct rate: FROM_TO
  const direct = Number(rates[`${from}_${to}`]);
  if (Number.isFinite(direct) && direct > 0) {
    return amount * direct;
  }

  // 2. Inverse rate: TO_FROM
  const inverse = Number(rates[`${to}_${from}`]);
  if (Number.isFinite(inverse) && inverse > 0) {
    return amount / inverse;
  }

  // 3. Cross-rate via GBP (e.g. EUR -> GBP -> AUD, THB -> GBP -> AUD)
  if (from !== 'GBP' && to !== 'GBP') {
    const toGbpDirect = Number(rates[`${from}_GBP`]);
    const toGbpInverse = Number(rates[`GBP_${from}`]);
    const gbpAmount =
      Number.isFinite(toGbpDirect) && toGbpDirect > 0
        ? amount * toGbpDirect
        : Number.isFinite(toGbpInverse) && toGbpInverse > 0
        ? amount / toGbpInverse
        : null;

    if (gbpAmount !== null) {
      const fromGbpDirect = Number(rates[`GBP_${to}`]);
      const fromGbpInverse = Number(rates[`${to}_GBP`]);
      if (Number.isFinite(fromGbpDirect) && fromGbpDirect > 0) {
        return gbpAmount * fromGbpDirect;
      }
      if (Number.isFinite(fromGbpInverse) && fromGbpInverse > 0) {
        return gbpAmount / fromGbpInverse;
      }
    }
  }

  console.warn(`[fx] no rate for ${from}->${to}, using 1:1`);
  return amount;
}

/**
 * Extracts original foreign card-tap metadata (e.g. €14.50 EUR on a Monzo GBP or Wise GBP transaction)
 * if the bank already settled the transaction into GBP/AUD.
 */
export function getForeignCurrencyDisplay(
  tx: { amount?: number; currency?: string | null; raw?: any },
  baseCurrency: string = 'GBP',
): { amount: number; currency: string } | null {
  const base = (baseCurrency || 'GBP').toUpperCase();
  const txCur = (tx.currency || base).toUpperCase();

  // Case A: Transaction itself is stored in a foreign currency (e.g. EUR, AUD, USD)
  if (txCur !== base) {
    return {
      amount: Math.abs(Number(tx.amount) || 0),
      currency: txCur,
    };
  }

  // Case B: Bank settled the transaction into GBP (e.g. Monzo/Wise), and stored the original foreign tap in raw
  const raw = tx.raw as any;
  const foreignCur = String(raw?.foreign_currency || raw?.local_currency || '').toUpperCase();
  const foreignAmt = Number(raw?.foreign_amount ?? raw?.local_amount);
  if (foreignCur && foreignCur !== base && Number.isFinite(foreignAmt) && Math.abs(foreignAmt) > 0) {
    return {
      amount: Math.abs(foreignAmt),
      currency: foreignCur,
    };
  }

  return null;
}
