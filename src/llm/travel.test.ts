import { describe, expect, it, vi } from 'vitest'
import { estimateTravel, pairKey } from './travel'

describe('odhad doby cesty', () => {
  it('asks once for all pairs and keeps only sensible minutes', async () => {
    const generateJson = vi.fn().mockResolvedValue({
      estimates: [
        { index: 0, minutes: 150.4 },
        { index: 1, minutes: -1 },
      ],
    })
    const result = await estimateTravel(
      [
        { from: 'Praha', to: 'Brno, Zelňák' },
        { from: 'Q22', to: 'Brno, Zelňák' },
        { from: 'Ostrava', to: 'Brno, Zelňák' },
      ],
      { generateJson },
    )
    expect(result.map((item) => item.minutes)).toEqual([150, null, null])
    expect(generateJson).toHaveBeenCalledTimes(1)
    // Modelu jdou jen názvy míst.
    expect(generateJson.mock.calls[0][0].parts[0].text).toBe(
      '0: "Praha" → "Brno, Zelňák"\n1: "Q22" → "Brno, Zelňák"\n2: "Ostrava" → "Brno, Zelňák"',
    )
  })

  it('treats a pair the same in both directions and regardless of case', () => {
    expect(pairKey('Praha ', 'brno')).toBe(pairKey('Brno', 'praha'))
  })
})
