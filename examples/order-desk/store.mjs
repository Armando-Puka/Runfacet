import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec(`
  CREATE TABLE inventory (
    sku TEXT PRIMARY KEY,
    available INTEGER NOT NULL CHECK (available >= 0),
    price_cents INTEGER NOT NULL
  );
  INSERT INTO inventory VALUES ('orbit', 8, 4800);
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY,
    sku TEXT NOT NULL REFERENCES inventory(sku),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    total_cents INTEGER NOT NULL
  );
`)

const stock = db.prepare('SELECT available, price_cents AS price FROM inventory WHERE sku = ?')
const decrement = db.prepare('UPDATE inventory SET available = available - ? WHERE sku = ?')
const insert = db.prepare('INSERT INTO orders (sku, quantity, total_cents) VALUES (?, ?, ?)')

export function readStock() {
  return stock.get('orbit')
}

function takeUnits(quantity) {
  decrement.run(quantity, 'orbit')
}

function saveOrder(quantity, total) {
  return insert.run('orbit', quantity, total).lastInsertRowid
}

export function createOrder(quantity) {
  db.exec('BEGIN')
  try {
    const { available, price } = readStock()
    if (quantity > available) {
      db.exec('ROLLBACK')
      return { error: 'Insufficient stock. Try a smaller quantity or restock.', available, price }
    }
    takeUnits(quantity)
    const total = quantity * price
    const id = saveOrder(quantity, total)
    db.exec('COMMIT')
    return { id, total, quantity, available: available - quantity, price }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function restock() {
  db.prepare('UPDATE inventory SET available = 8 WHERE sku = ?').run('orbit')
  return readStock()
}
