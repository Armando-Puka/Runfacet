const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
})
const form = document.querySelector('form')
const quantity = document.querySelector('#quantity')
const stock = document.querySelector('#stock')
const submit = document.querySelector('#place-order')
const refill = document.querySelector('#restock')
const receipt = document.querySelector('#receipt')
let available = 0

function updateStock(data) {
  available = data.available
  submit.disabled = !available
  stock.textContent = available ? available + ' in stock' : 'Sold out'
  stock.classList.toggle('empty', !available)
  document.querySelector('#price').textContent = currency.format(data.price / 100)
}

function renderReceipt(data) {
  if (data.available != null) updateStock(data)
  receipt.className = data.error ? 'error' : 'success'
  receipt.textContent = data.error || (data.id
    ? 'Order #' + String(data.id).padStart(3, '0') + ' placed · ' + currency.format(data.total / 100)
    : 'Stock replenished')
}

async function requestJson(url, body) {
  submit.disabled = refill.disabled = quantity.disabled = true
  try {
    const response = await fetch(url, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    return await response.json()
  } catch {
    return { error: 'Cannot reach Order desk. Check the server and try again.' }
  } finally {
    submit.disabled = !available
    refill.disabled = quantity.disabled = false
  }
}

async function placeOrder(event) {
  event.preventDefault()
  renderReceipt(await requestJson('/orders', { quantity: Number(quantity.value) }))
}

async function restockShelf() {
  renderReceipt(await requestJson('/restock', {}))
}

form.addEventListener('submit', placeOrder)
refill.addEventListener('click', restockShelf)
const initial = await requestJson('/stock')
if (initial.error) renderReceipt(initial)
else updateStock(initial)
