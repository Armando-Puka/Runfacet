const form = document.querySelector('form')
const stock = document.querySelector('#stock')
const outcome = document.querySelector('#outcome')
const reset = document.querySelector('#reset')
const compare = document.querySelector('#compare')
const controls = form.querySelectorAll('button')
const bridge = window.runfacetTrace
const messages = {
  RESERVED: 'Reserved. Trace saved.',
  INVALID_QUANTITY: 'Enter a whole number greater than zero. Trace saved.',
  INSUFFICIENT_STOCK: 'There is not enough stock. Trace saved.',
}

function setControlsBusy(value) {
  for (const button of controls) button.disabled = value
}

async function loadStock(url, method = 'GET') {
  const response = await fetch(url, { method })
  const result = await response.json()
  stock.textContent = result.available
}

function beginReservation(quantity, start) {
  return bridge?.begin({
    title: 'Reserve ' + quantity, operation: 'reserve-inventory', seed: 'available=' + start,
  })
}

function captureStock(quantity) {
  return {
    title: 'Inventory reservation', message: outcome.textContent || 'Processing reservation',
    fields: [{ label: 'Quantity', value: quantity || 'Empty' }, { label: 'Available', value: stock.textContent }],
  }
}

function showReservationStep(step, quantity, token) {
  if (step.after) stock.textContent = step.after.available
  outcome.textContent = step.label
  bridge?.step(token, { ...step, checkpoint: captureStock(quantity) })
}

async function submitReservation(quantity, fresh, token) {
  let pending = ''
  try {
    const response = await fetch('/reserve', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ quantity, fresh, runId: token }),
    })
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      pending += chunk
      const lines = pending.split('\n')
      pending = lines.pop()
      for (const line of lines.filter(Boolean)) {
        const message = JSON.parse(line)
        if (message.error) throw new Error(message.error)
        if (message.step) showReservationStep(message.step, quantity, token)
        if (message.result) {
          outcome.textContent = messages[message.result.code]
          bridge?.finish(token, message.result.code)
          return message.result.code
        }
      }
    }
    throw new Error('No reservation outcome was received.')
  } catch (error) {
    bridge?.finish(token, 'Incomplete', { incomplete: true })
    throw error
  }
}

async function reserveStock() {
  const quantity = new FormData(form).get('quantity')
  const token = beginReservation(quantity, stock.textContent)
  await submitReservation(quantity, false, token)
}

async function compareReservations() {
  const seed = 6
  const a = beginReservation('2', seed), b = beginReservation('9', seed)
  try {
    stock.textContent = String(seed)
    const accepted = await submitReservation('2', true, a)
    stock.textContent = String(seed)
    const blocked = await submitReservation('9', true, b)
    outcome.textContent = '2 units · ' + accepted + ' / 9 units · ' + blocked
  } finally {
    bridge?.finish(a, 'Incomplete', { incomplete: true })
    bridge?.finish(b, 'Incomplete', { incomplete: true })
    await loadStock('/stock')
  }
}

async function handleInventoryAction(event) {
  event?.preventDefault()
  setControlsBusy(true)
  try {
    if (event?.currentTarget === form) await reserveStock()
    else if (event?.currentTarget === compare) await compareReservations()
    else if (event?.currentTarget === reset) {
      await loadStock('/reset', 'POST')
      outcome.textContent = 'Stock reset.'
    } else await loadStock('/stock')
  } catch (error) {
    outcome.textContent = error.message
  } finally {
    setControlsBusy(false)
  }
}

form.addEventListener('submit', handleInventoryAction)
reset.addEventListener('click', handleInventoryAction)
compare.addEventListener('click', handleInventoryAction)
void handleInventoryAction()
