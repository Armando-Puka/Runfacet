const path = 'examples/browser-sandbox/reservation.mjs'
const source = (start, end) => ({ path, start, end })

export const initialStock = 6

export function reserve(rawQuantity, available) {
  const quantity = typeof rawQuantity === 'string' && /^\d{1,2}$/.test(rawQuantity.trim()) ? Number(rawQuantity) : NaN
  const valid = Number.isInteger(quantity) && quantity > 0
  const steps = [{
    label: 'Parse order input',
    source: source(7, 8),
    input: { quantity: rawQuantity },
    output: { quantity: valid ? quantity : null, valid },
  }]

  const code = !valid ? 'INVALID_QUANTITY' : quantity > available ? 'INSUFFICIENT_STOCK' : 'RESERVED'
  const accepted = code === 'RESERVED'
  steps.push({
    label: 'Decide whether to reserve stock',
    source: source(16, 17),
    input: { quantity: valid ? quantity : null, available },
    output: { accepted, code },
  })

  const remaining = accepted ? available - quantity : available
  steps.push({
    label: accepted ? 'Apply reservation' : 'Return without changing stock',
    source: source(25, 25),
    input: { accepted, requested: valid ? quantity : null },
    output: { remaining },
    before: { available },
    after: { available: remaining },
  })

  return { remaining, accepted, code, trace: {
    version: 1, title: 'Reserve inventory · ' + code, provenance: 'observed', steps,
  } }
}
