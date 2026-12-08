/**
 * Persistencia en PostgreSQL (opcional).
 *
 * Funcionamiento ("write-through"):
 *   • Al arrancar, `init(store)` crea las tablas si no existen y carga en memoria
 *     lo que haya en la base de datos (usuarios, empresas, sesiones, propiedades
 *     publicadas, transacciones, ofertas…).
 *   • Las lecturas siguen saliendo de memoria (rápido y sin cambiar los servicios).
 *   • Cada cambio se guarda en la base de datos con las funciones `save*`.
 *
 * Si no existe la variable DATABASE_URL, todo queda en memoria como antes
 * (útil en local y en las pruebas). En Railway, DATABASE_URL la da el servicio
 * de PostgreSQL: referencia `${{ Postgres.DATABASE_URL }}` en las variables de la app.
 *
 * Los datos de ejemplo (data/*.json y las cuentas demo) se generan siempre al
 * arrancar; la BD guarda lo que crean o cambian los usuarios.
 *
 * Nota: como las lecturas salen de memoria, la app debe correr en UNA sola
 * instancia (la configuración por defecto de Railway).
 */
const { enrichProperty } = require('./enrich');

let pool = null;

/** Tablas (se crean solo las que falten al arrancar). */
const TABLES = {
  published_properties: `(
    id          INTEGER PRIMARY KEY,
    plan        TEXT NOT NULL,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  offers: `(
    id            INTEGER PRIMARY KEY,
    property_id   INTEGER NOT NULL,
    plan          TEXT NOT NULL,
    amount        NUMERIC NOT NULL,
    payment_terms TEXT,
    message       TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  roommate_messages: `(
    id          INTEGER PRIMARY KEY,
    roommate_id INTEGER NOT NULL,
    to_name     TEXT NOT NULL,
    from_plan   TEXT NOT NULL,
    text        TEXT,
    sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Antigua tabla (un perfil por plan): ya no se usa, se deja para no borrar datos
  roommate_profiles: `(
    plan      TEXT PRIMARY KEY,
    data      JSONB NOT NULL,
    saved_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  /** Perfil de roommate de cada usuario (visible para los demás en la búsqueda). */
  user_roommate_profiles: `(
    user_id   INTEGER PRIMARY KEY,
    data      JSONB NOT NULL,
    saved_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  /** Subastas que los dueños activan o quitan (data = null: subasta quitada). */
  property_auctions: `(
    property_id INTEGER PRIMARY KEY,
    data        JSONB,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  users: `(
    id          INTEGER PRIMARY KEY,
    data        JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  companies: `(
    id          INTEGER PRIMARY KEY,
    data        JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  sessions: `(
    token       TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  transactions: `(
    id          INTEGER PRIMARY KEY,
    data        JSONB NOT NULL
  )`,
  favorites: `(
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL,
    property_id INTEGER NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  conversations: `(
    id          INTEGER PRIMARY KEY,
    data        JSONB NOT NULL
  )`,
  chat_messages: `(
    id          INTEGER PRIMARY KEY,
    data        JSONB NOT NULL
  )`,
};

async function migrate() {
  const { rows } = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
  const existing = new Set(rows.map((r) => r.table_name));
  for (const [name, ddl] of Object.entries(TABLES)) {
    if (!existing.has(name)) await pool.query(`CREATE TABLE ${name} ${ddl}`);
  }
}

/** ¿Hay base de datos conectada? */
const enabled = () => pool !== null;

/** SSL: la red interna de Railway y localhost no lo usan; las URLs públicas sí. */
function sslFor(url) {
  if (process.env.PGSSL === 'false') return false;
  if (process.env.PGSSL === 'true') return { rejectUnauthorized: false };
  const host = new URL(url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.railway.internal') ? false : { rejectUnauthorized: false };
}

/**
 * Conecta, crea las tablas y carga los datos guardados dentro de `store`.
 * `options.pool` permite inyectar un pool ya creado (lo usan las pruebas).
 */
async function init(store, { url = process.env.DATABASE_URL, pool: injected } = {}) {
  if (injected) {
    pool = injected;
  } else if (!url) {
    console.log('  Base de datos     →  no configurada (DATABASE_URL vacío): datos en memoria');
    store.applySales();
    return;
  } else {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: url, ssl: sslFor(url), max: 5 });
  }
  pool.on('error', (err) => console.error('PostgreSQL:', err.message));

  await migrate();
  await load(store);
  console.log('  Base de datos     →  PostgreSQL conectado');
}

/** Reemplaza (por id) o añade registros de la BD sobre los que ya hay en memoria. */
function mergeById(list, records) {
  records.forEach((rec) => {
    const i = list.findIndex((x) => x.id === rec.id);
    if (i >= 0) list[i] = rec; else list.push(rec);
  });
}

async function load(store) {
  const [props, offers, messages, profiles, auctionRows, users, companies, sessions, transactions, favorites, conversations, chatMessages] = await Promise.all([
    pool.query('SELECT id, data FROM published_properties ORDER BY id'),
    pool.query('SELECT * FROM offers ORDER BY id'),
    pool.query('SELECT * FROM roommate_messages ORDER BY id'),
    pool.query('SELECT user_id, data, saved_at FROM user_roommate_profiles ORDER BY saved_at'),
    pool.query('SELECT property_id, data FROM property_auctions'),
    pool.query('SELECT id, data FROM users ORDER BY id'),
    pool.query('SELECT id, data FROM companies ORDER BY id'),
    pool.query('SELECT token, user_id FROM sessions'),
    pool.query('SELECT id, data FROM transactions ORDER BY id'),
    pool.query('SELECT id, user_id, property_id, created_at FROM favorites ORDER BY created_at, id'),
    pool.query('SELECT id, data FROM conversations ORDER BY id'),
    pool.query('SELECT id, data FROM chat_messages ORDER BY id'),
  ]);

  store.favorites = favorites.rows.map((r) => ({
    id: r.id, userId: r.user_id, propertyId: r.property_id, createdAt: new Date(r.created_at).toISOString(),
  }));
  store.conversations = conversations.rows.map((r) => ({ ...r.data, id: r.id }));
  store.chatMessages = chatMessages.rows.map((r) => ({ ...r.data, id: r.id }));

  mergeById(store.users, users.rows.map((r) => ({ ...r.data, id: r.id })));
  mergeById(store.companies, companies.rows.map((r) => ({ ...r.data, id: r.id })));
  sessions.rows.forEach((r) => store.sessions.set(r.token, r.user_id));
  mergeById(store.transactions, transactions.rows.map((r) => ({ ...r.data, id: r.id })));

  const { setOwner } = require('./seed');
  const seedIds = new Set(store.properties.map((p) => p.id));
  props.rows.forEach((r) => {
    if (seedIds.has(r.id)) return;
    const property = enrichProperty({ ...r.data, id: r.id }, store.reference);
    const owner = store.users.find((u) => u.id === property.ownerUserId);
    if (owner) setOwner(property, owner);
    store.properties.push(property);
  });
  store.applySales();

  // Subastas activadas o quitadas por los dueños (después de cargar las propiedades)
  const auctions = require('./auction.service');
  auctionRows.rows.forEach((r) => auctions.applyAuction(r.property_id, r.data));

  store.offers = offers.rows.map((r) => ({
    id: r.id, propertyId: r.property_id, plan: r.plan, amount: Number(r.amount),
    paymentTerms: r.payment_terms, message: r.message, createdAt: r.created_at.toISOString(),
  }));

  store.messages = messages.rows.map((r) => ({
    id: r.id, to: r.to_name, fromPlan: r.from_plan, text: r.text, sentAt: r.sent_at.toISOString(),
  }));

  store.roommateProfiles = profiles.rows.map((r) => ({ ...r.data, userId: r.user_id, savedAt: new Date(r.saved_at).toISOString() }));
}

// ---------------------------------------------------------------------------
// Escrituras (no hacen nada si no hay base de datos)
// ---------------------------------------------------------------------------

async function query(sql, params) {
  if (!pool) return;
  await pool.query(sql, params);
}

/** Guarda una propiedad publicada (solo sus datos base; lo derivado se recalcula al cargar). */
function saveProperty(property, plan) {
  const { owner, gallery, nearby, maintenance, utilitiesEst, description, soldTo, ...raw } = property;
  return query('INSERT INTO published_properties (id, plan, data) VALUES ($1, $2, $3)', [property.id, plan, raw]);
}

function saveOffer(offer) {
  return query(
    'INSERT INTO offers (id, property_id, plan, amount, payment_terms, message, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [offer.id, offer.propertyId, offer.plan, offer.amount, offer.paymentTerms, offer.message, offer.createdAt]
  );
}

function saveMessage(roommateId, message) {
  return query(
    'INSERT INTO roommate_messages (id, roommate_id, to_name, from_plan, text, sent_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [message.id, roommateId, message.to, message.fromPlan, message.text, message.sentAt]
  );
}

function saveRoommateProfile(record) {
  const { userId, savedAt, ...data } = record;
  return query(
    `INSERT INTO user_roommate_profiles (user_id, data, saved_at) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, saved_at = EXCLUDED.saved_at`,
    [userId, data, savedAt]
  );
}

/** Guarda la subasta de una propiedad (`null` = el dueño la quitó). */
function saveAuction(propertyId, auction) {
  return query(
    `INSERT INTO property_auctions (property_id, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (property_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [propertyId, auction || null]
  );
}

function deleteRoommateProfile(userId) {
  return query('DELETE FROM user_roommate_profiles WHERE user_id = $1', [userId]);
}

/** Guarda un usuario completo (datos, puntos, hash de contraseña). */
function saveUser(user) {
  const { id, ...data } = user;
  return query(
    `INSERT INTO users (id, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [id, data]
  );
}

function saveCompany(company) {
  const { id, ...data } = company;
  return query(
    `INSERT INTO companies (id, data, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
    [id, data]
  );
}

/** Guarda (o reasigna) una sesión. */
function saveSession(token, userId) {
  return query(
    `INSERT INTO sessions (token, user_id) VALUES ($1, $2)
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id`,
    [token, userId]
  );
}

function deleteSession(token) {
  return query('DELETE FROM sessions WHERE token = $1', [token]);
}

function saveTransaction(tx) {
  const { id, ...data } = tx;
  return query('INSERT INTO transactions (id, data) VALUES ($1, $2)', [id, data]);
}

function saveFavorite(fav) {
  return query(
    'INSERT INTO favorites (id, user_id, property_id, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING',
    [fav.id, fav.userId, fav.propertyId, fav.createdAt]
  );
}

function deleteFavorite(userId, propertyId) {
  return query('DELETE FROM favorites WHERE id = $1', [`${userId}:${propertyId}`]);
}

/** Guarda una conversación (nueva o actualizada: último mensaje, lecturas). */
function saveConversation(conversation) {
  const { id, ...data } = conversation;
  return query(
    `INSERT INTO conversations (id, data) VALUES ($1, $2)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`,
    [id, data]
  );
}

function saveChatMessage(message) {
  const { id, ...data } = message;
  return query('INSERT INTO chat_messages (id, data) VALUES ($1, $2)', [id, data]);
}

async function close() {
  if (pool) await pool.end();
  pool = null;
}

module.exports = {
  init, enabled, close,
  saveProperty, saveOffer, saveMessage, saveRoommateProfile, deleteRoommateProfile, saveAuction,
  saveUser, saveCompany, saveSession, deleteSession, saveTransaction,
  saveFavorite, deleteFavorite, saveConversation, saveChatMessage,
};
