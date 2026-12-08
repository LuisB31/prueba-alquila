/**
 * Subastas inversas creadas por los propios usuarios.
 *
 * El dueño elige cuánto está dispuesto a bajar en total y la página le arma
 * 5 rebajas semanales iguales; la quinta (la última) es su precio mínimo.
 *
 *   precio inicial → rebaja 1 → rebaja 2 → rebaja 3 → rebaja 4 → rebaja 5 (= mínimo)
 *
 * El precio baja solo: `sync()` calcula cuántas semanas pasaron desde el
 * inicio y aplica las rebajas que correspondan (no hace falta ningún cron).
 */
const store = require('./store');
const { HttpError } = require('../middleware/errors');

const STEPS = 5;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Cuánto puede bajar en total el dueño (la página ofrece estas opciones). */
const DISCOUNT_OPTIONS = [
  { pct: 5, label: 'Suave', hint: 'Rebajas pequeñas, conservas casi todo el precio.' },
  { pct: 10, label: 'Moderada', hint: 'El equilibrio más usado.' },
  { pct: 15, label: 'Atractiva', hint: 'Llama más la atención de compradores.' },
  { pct: 20, label: 'Agresiva', hint: 'Para vender rápido.' },
  { pct: 25, label: 'Liquidación', hint: 'Máxima rebaja: vender cuanto antes.' },
];

/** Redondea a $100 (o a $5 en precios bajos, p. ej. alquileres). */
const roundPrice = (n, price) => (price >= 10000 ? Math.round(n / 100) * 100 : Math.round(n / 5) * 5);

/** Las 5 rebajas para un precio y un % total. La última es el precio mínimo. */
function buildSchedule(price, pct) {
  const minPrice = roundPrice(price * (1 - pct / 100), price);
  const step = (price - minPrice) / STEPS;
  return Array.from({ length: STEPS }, (_, i) => (i === STEPS - 1 ? minPrice : roundPrice(price - step * (i + 1), price)));
}

/** Opciones que la página le ofrece al dueño para una propiedad. */
function options(price) {
  return DISCOUNT_OPTIONS.map((o) => {
    const schedule = buildSchedule(price, o.pct);
    return { ...o, schedule, minPrice: schedule[STEPS - 1] };
  });
}

/**
 * Actualiza precio y "días para la próxima rebaja" según el tiempo pasado.
 * Solo afecta a subastas con calendario (`schedule`); las de ejemplo quedan igual.
 */
function sync(p, now = Date.now()) {
  const a = p.auction;
  if (!a || !Array.isArray(a.schedule) || !a.startedAt) return p;
  const elapsed = Math.max(0, now - new Date(a.startedAt).getTime());
  const applied = Math.min(STEPS, Math.floor(elapsed / WEEK_MS));
  a.currentStep = applied;
  p.price = applied ? a.schedule[applied - 1] : a.initialPrice;
  a.finished = applied >= STEPS;
  a.daysLeft = a.finished ? 0 : Math.max(1, Math.ceil(((applied + 1) * WEEK_MS - elapsed) / DAY_MS));
  a.step = applied < STEPS ? p.price - a.schedule[applied] : 0;
  return p;
}

const syncAll = () => store.properties.forEach((p) => sync(p));

function ownedProperty(user, propertyId) {
  const p = store.properties.find((x) => x.id === propertyId);
  if (!p) throw new HttpError(404, `No existe la propiedad #${propertyId}.`);
  if (p.ownerUserId !== user.id) throw new HttpError(403, 'Solo el dueño puede poner esta propiedad en subasta.');
  return p;
}

/** Opciones para una propiedad propia (la que se ve en el modal "Poner en subasta"). */
function planFor(user, propertyId) {
  const p = ownedProperty(user, propertyId);
  const base = p.auction?.initialPrice || p.price;
  return { propertyId: p.id, title: p.title, txType: p.txType, price: base, options: options(base) };
}

/**
 * Prepara la subasta (no la aplica: la ruta la guarda primero en la BD).
 * @returns {object} auction
 */
function buildAuction(user, propertyId, pct) {
  const p = ownedProperty(user, propertyId);
  if (p.soldTo) throw new HttpError(400, 'Esta propiedad ya se vendió.');
  if (p.auction) throw new HttpError(409, 'Esta propiedad ya está en subasta.');
  const option = DISCOUNT_OPTIONS.find((o) => o.pct === pct);
  if (!option) throw new HttpError(400, `Elige una de las rebajas ofrecidas: ${DISCOUNT_OPTIONS.map((o) => `${o.pct}%`).join(', ')}.`);

  const schedule = buildSchedule(p.price, pct);
  return {
    active: true,
    userCreated: true,
    discountPct: pct,
    initialPrice: p.price,
    minPrice: schedule[STEPS - 1],
    schedule,
    step: p.price - schedule[0],
    currentStep: 0,
    daysLeft: 7,
    startedAt: new Date().toISOString(),
  };
}

/** Aplica (o quita, con `null`) la subasta de una propiedad en memoria. */
function applyAuction(propertyId, auction) {
  const p = store.properties.find((x) => x.id === propertyId);
  if (!p) return null;
  if (auction) {
    p.auction = { ...auction };
    sync(p);
  } else {
    if (p.auction?.initialPrice) p.price = p.auction.initialPrice; // vuelve a su precio original
    p.auction = null;
  }
  return p;
}

/** Comprueba que se puede quitar la subasta (dueño y subasta activa). */
function assertCanCancel(user, propertyId) {
  const p = ownedProperty(user, propertyId);
  if (!p.auction) throw new HttpError(400, 'Esta propiedad no está en subasta.');
  return p;
}

module.exports = {
  STEPS, DISCOUNT_OPTIONS, buildSchedule, options, sync, syncAll, planFor, buildAuction, applyAuction, assertCanCancel,
};
