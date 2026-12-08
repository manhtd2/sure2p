type Tr = (vi: string, en: string) => string

/** "người mua" / "người bán" in Vietnamese, Buyer / Seller in English. Pass lower for use inside a sentence. */
export function roleLabel(role: 'buyer' | 'seller', tr: Tr, lower = false): string {
  const vi = role === 'buyer' ? 'người mua' : 'người bán'
  const label = tr(lower ? vi : vi.charAt(0).toUpperCase() + vi.slice(1), role === 'buyer' ? 'Buyer' : 'Seller')
  return label
}
