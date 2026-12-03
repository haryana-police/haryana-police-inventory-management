'use strict';
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const PG_CONFIG = {
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 55432),
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'Kapil@123',
};
const DB_NAME = process.env.PGDATABASE || 'haryana_police_inventory';

async function main() {
  // 1. Connect to default 'postgres' database to ensure target DB exists
  const admin = new Client({ ...PG_CONFIG, database: 'postgres' });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
  if (exists.rows.length === 0) {
    await admin.query(`CREATE DATABASE "${DB_NAME}"`);
    console.log(`[pg-migrate] Created database: ${DB_NAME}`);
  } else {
    console.log(`[pg-migrate] Database already exists: ${DB_NAME}`);
  }
  await admin.end();

  // 2. Connect to target DB and create tables
  const client = new Client({ ...PG_CONFIG, database: DB_NAME });
  await client.connect();

  await client.query(`CREATE TABLE IF NOT EXISTS app_state (
    id INT PRIMARY KEY,
    data JSONB NOT NULL
  )`);

  await client.query(`CREATE TABLE IF NOT EXISTS rt_events (
    id BIGSERIAL PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    scope JSONB NOT NULL DEFAULT '{}',
    payload JSONB,
    dedupe TEXT UNIQUE,
    created_at BIGINT NOT NULL
  )`);
  console.log('[pg-migrate] Tables app_state & rt_events ensured.');

  // 3. Read local-data/db.json and migrate
  const dbFile = path.join(__dirname, 'local-data', 'db.json');
  if (!fs.existsSync(dbFile)) {
    console.log('[pg-migrate] No local-data/db.json found. Empty tables ready.');
    await client.end();
    return;
  }

  const raw = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  if (raw && raw.app_state) {
    await client.query(
      `INSERT INTO app_state (id, data) VALUES (1, $1::jsonb)
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
      [JSON.stringify(raw.app_state)]
    );
    const usersCount = Array.isArray(raw.app_state['hp_inventory.users']) ? raw.app_state['hp_inventory.users'].length : 0;
    const itemsCount = Array.isArray(raw.app_state['hp_inventory.items']) ? raw.app_state['hp_inventory.items'].length : 0;
    console.log(`[pg-migrate] Migrated app_state (users: ${usersCount}, items: ${itemsCount}).`);
  }

  const events = Array.isArray(raw.rt_events) ? raw.rt_events : [];
  let evCount = 0;
  for (const ev of events) {
    await client.query(
      `INSERT INTO rt_events (type, title, message, scope, payload, dedupe, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
       ON CONFLICT (dedupe) DO NOTHING`,
      [
        ev.type || 'EVENT',
        ev.title || '',
        ev.message || '',
        JSON.stringify(ev.scope || {}),
        ev.payload ? JSON.stringify(ev.payload) : null,
        ev.dedupe || null,
        Number(ev.created_at || Date.now()),
      ]
    );
    evCount++;
  }
  console.log(`[pg-migrate] Migrated ${evCount} rt_events.`);

  await client.end();
  console.log('[pg-migrate] Migration complete!');
}

main().catch((err) => {
  console.error('[pg-migrate] Failed:', err);
  process.exit(1);
});
