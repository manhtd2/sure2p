import { NETWORK } from '@/lib/network'
import { useLang } from '@/i18n'

/** The network this build is running on, read from the same config the wallet uses. */
export function NetworkChip() {
  const { tr } = useLang()
  return (
    <span className="chip hidden md:inline-flex" title={NETWORK.isTestnet ? tr('Mạng thử nghiệm: tiền không có giá trị thật', 'Test network: the money has no real value') : NETWORK.name}>
      <span className="size-1.5 rounded-full bg-[var(--success)]" aria-hidden />
      {NETWORK.name}
    </span>
  )
}
