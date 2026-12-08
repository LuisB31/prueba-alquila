/**
 * /api/auctions — subastas inversas (el precio baja con el tiempo).
 */
const { Router } = require('express');
const properties = require('../services/properties.service');
const auctions = require('../services/auction.service');
const { requireId, optionalNumber, optionalText } = require('../middleware/validate');
const { HttpError, asyncHandler } = require('../middleware/errors');
const { requireRegistered } = require('../middleware/demoPlan');
const db = require('../services/db');

const router = Router();

/** GET /api/auctions — propiedades con subasta activa */
router.get('/', (req, res) => {
  const items = properties.listAuctions();
  res.json(items.map((a) => ({ ...a, mine: Boolean(req.user && a.ownerUserId === req.user.id) })));
});

/**
 * Subastas creadas por el dueño desde su perfil:
 *   GET    /api/auctions/plan/:propertyId   las 5 opciones de rebaja (con sus 5 precios)
 *   POST   /api/auctions/:propertyId/start  { discountPct }  pone la propiedad en subasta
 *   DELETE /api/auctions/:propertyId        quita la subasta (vuelve al precio original)
 */
router.get('/plan/:propertyId', requireRegistered, (req, res) => {
  res.json(auctions.planFor(req.user, requireId(req.params.propertyId, 'propertyId')));
});

router.post('/:propertyId/start', requireRegistered, asyncHandler(async (req, res) => {
  const id = requireId(req.params.propertyId, 'propertyId');
  const pct = optionalNumber(req.body?.discountPct, { min: 1, max: 90, label: 'discountPct' });
  const auction = auctions.buildAuction(req.user, id, pct);
  await db.saveAuction(id, auction);
  const p = auctions.applyAuction(id, auction);
  res.status(201).json({
    auction: p.auction,
    message: `📉 ¡"${p.title}" ya está en subasta! Bajará cada semana hasta su precio mínimo de ${auction.minPrice.toLocaleString('en-US')}.`,
  });
}));

router.delete('/:propertyId', requireRegistered, asyncHandler(async (req, res) => {
  const id = requireId(req.params.propertyId, 'propertyId');
  auctions.assertCanCancel(req.user, id);
  await db.saveAuction(id, null);
  const p = auctions.applyAuction(id, null);
  res.json({ message: `Subasta quitada. "${p.title}" vuelve a su precio de ${p.price.toLocaleString('en-US')}.` });
}));

/**
 * POST /api/auctions/:id/offers
 * Body: { amount, paymentTerms?, message? }
 */
router.post('/:id/offers', requireRegistered, asyncHandler(async (req, res) => {
  const id = requireId(req.params.id);
  const b = req.body || {};
  const amount = optionalNumber(b.amount, { min: 1, label: 'amount' });
  if (amount === undefined) throw new HttpError(400, 'El campo "amount" es obligatorio.');

  if (properties.findById(id).ownerUserId === req.user.id) {
    throw new HttpError(400, 'No puedes ofertar en la subasta de tu propia propiedad.');
  }
  const offer = properties.submitOffer(id, {
    amount,
    paymentTerms: optionalText(b.paymentTerms, { max: 100 }),
    message: optionalText(b.message, { max: 500 }),
    plan: req.plan,
  });
  await db.saveOffer(offer);
  res.status(201).json({ offer, message: '¡Oferta enviada con éxito! El vendedor revisará tu propuesta.' });
}));

module.exports = router;
