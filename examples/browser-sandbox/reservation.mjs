const path = 'examples/browser-sandbox/reservation.mjs'
const source = (start, end) => ({ path, start, end })

export const initialStock = 6

export function reserve(rawQuantity, available, onStep = () => {}) {
  const steps = []
  const record = step => {
    steps.push(step)
    onStep(step)
  }
  const quantity = typeof rawQuantity === 'string' && /^\d{1,2}$/.test(rawQuantity.trim()) ? Number(rawQuantity) : NaN
  const valid = Number.isInteger(quantity) && quantity > 0
  record({
    key: 'parse',
    label: 'Parse order input',
    source: source(12, 13),
    input: { quantity: rawQuantity },
    output: { quantity: valid ? quantity : null, valid },
  })

  const code = !valid ? 'INVALID_QUANTITY' : quantity > available ? 'INSUFFICIENT_STOCK' : 'RESERVED'
  const accepted = code === 'RESERVED'
  record({
    key: 'stock-check',
    label: 'Decide whether to reserve stock',
    detail: 'A valid quantity is accepted when it is at most the available stock.',
    branch: code,
    source: source(22, 23),
    input: { quantity: valid ? quantity : null, available },
    output: { accepted, code },
  })

  const remaining = accepted ? available - quantity : available
  record({
    key: accepted ? 'write' : 'reject',
    label: accepted ? 'Apply reservation' : 'Return without changing stock',
    source: source(34, 34),
    input: { accepted, requested: valid ? quantity : null },
    output: { remaining },
    before: { available },
    after: { available: remaining },
  })

  return { remaining, accepted, code, trace: {
    version: 1, title: 'Reserve ' + rawQuantity, operation: 'reserve-inventory', seed: 'available=' + available,
    outcome: code, provenance: 'observed', steps,
  } }
}
