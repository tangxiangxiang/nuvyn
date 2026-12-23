// Distribute room in complete-record increments. Every busy module can show
// three rows before the outer recap needs to scroll; shorter lists stay natural.
export function allocateActivityModuleHeights(rowEnds: readonly (readonly number[])[], available: number): number[] {
  const indices = rowEnds.map(rows => Math.min(rows.length, 3) - 1)
  const heights = rowEnds.map((rows, i) => rows[indices[i]!] ?? 0)
  let remaining = Math.max(0, Math.floor(available) - heights.reduce((sum, height) => sum + height, 0))
  while (remaining > 0) {
    let selected = -1
    for (let i = 0; i < rowEnds.length; i++) {
      const next = rowEnds[i]![indices[i]! + 1]
      if (next === undefined || next - heights[i]! > remaining) continue
      if (selected === -1 || heights[i]! < heights[selected]!) selected = i
    }
    if (selected === -1) break
    const index = indices[selected]! + 1
    indices[selected] = index
    const next = rowEnds[selected]![index]!
    remaining -= next - heights[selected]!
    heights[selected] = next
  }
  return heights
}
