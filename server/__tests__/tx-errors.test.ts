import { describe, expect, it } from 'vitest'
import { parseTxError } from '../../src/hooks/useTx'

const tr = (vi: string) => vi

describe('wallet and RPC errors', () => {
  it('a wallet RPC that cannot broadcast is its own problem with a repair, not a contract rejection', () => {
    const err = new Error('RPC 0x4cef52 Custom eth_sendRawTransaction: method not supported')
    const r = parseTxError(err, tr)
    expect(r.fix).toBe('rpc')
    expect(r.rejected).toBe(false)
    expect(r.message).toMatch(/RPC/)
    expect(r.message).not.toMatch(/hợp đồng từ chối/)
  })

  it('still tells a real revert and a refusal in the wallet apart', () => {
    expect(parseTxError(new Error('The contract function "fundBuyer" reverted with the following reason: ERC20: transfer amount exceeds balance'), tr).fix).toBeUndefined()
    expect(parseTxError(Object.assign(new Error('User rejected the request.'), { code: 4001 }), tr).rejected).toBe(true)
  })
})
