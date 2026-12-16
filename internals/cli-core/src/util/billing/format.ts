export function formatCurrency(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

export function extractDatePortion(isoString: string): string {
  return isoString.slice(0, 10);
}

/** Formats minor units (cents for USD) as a price, e.g. 20000 -> "$200.00". */
export function formatMinorUnits(amount: number, currency = 'usd'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(amount / 100);
}
