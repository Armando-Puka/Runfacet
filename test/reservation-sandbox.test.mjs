import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialStock, reserve } from '../examples/browser-sandbox/reservation.mjs'
import { validateTrace } from '../dist/main/runs/investigation.js'

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')

test('a successful reservation records the submitted value and updates fixture stock', async () => {
  const outcome = reserve('2', initialStock)
  assert.equal(outcome.code, 'RESERVED')
  const trace = await validateTrace({ root }, outcome.trace)
  assert.equal(trace.provenance, 'observed')
  assert.deepEqual(trace.steps[0].input, { quantity: '2' })
  assert.deepEqual(trace.steps[0].output, { quantity: 2, valid: true })
  assert.deepEqual(trace.steps[2].before, { available: 6 })
  assert.deepEqual(trace.steps[2].after, { available: 4 })
})

test('invalid or excessive reservations record distinct decisions and keep stock', () => {
  for (const [quantity, code] of [['0', 'INVALID_QUANTITY'], ['9', 'INSUFFICIENT_STOCK']]) {
    const outcome = reserve(quantity, initialStock)
    assert.equal(outcome.code, code)
    assert.equal(outcome.remaining, initialStock)
    assert.deepEqual(outcome.trace.steps[2].before, outcome.trace.steps[2].after)
  }
})
