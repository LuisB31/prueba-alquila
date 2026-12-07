/**
 * /api/roommates — búsqueda de compañeros de habitación.
 */
const { Router } = require('express');
const roommates = require('../services/roommates.service');
const { requireRegistered } = require('../middleware/demoPlan');
const { requireId, asBool, optionalText, optionalNumber } = require('../middleware/validate');
const { asyncHandler } = require('../middleware/errors');
const social = require('../services/social.service');
const db = require('../services/db');

const router = Router();

/** GET /api/roommates?gender=&age=&occupation=&schedule=&pets= (incluye perfiles de otros usuarios) */
router.get('/', (req, res) => {
  const q = req.query;
  const items = roommates.search({
    gender: q.gender, age: q.age, occupation: q.occupation, schedule: q.schedule, petsOnly: asBool(q.pets),
  }, req.user);
  res.json({ total: items.length, items });
});

/**
 * Rutas de "mi perfil" — van ANTES de "/:id" para que "profile" no se interprete como un id.
 *   GET    /api/roommates/profile  mi perfil (profile: null si aún no lo creé)
 *   POST   /api/roommates/profile  crea o actualiza mi perfil (lo verán los demás usuarios)
 *   DELETE /api/roommates/profile  deja de publicar mi perfil
 */
router.get('/profile', requireRegistered, (req, res) => {
  res.json({ profile: roommates.getProfile(req.user) });
});

router.post('/profile', requireRegistered, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const existed = Boolean(roommates.getProfile(req.user));
  const record = roommates.buildProfile(req.user, {
    about: optionalText(b.about, { max: 500 }),
    age: optionalNumber(b.age, { min: 18, max: 99, label: 'edad' }) ?? null,
    gender: ['M', 'F'].includes(b.gender) ? b.gender : '',
    occupation: ['Estudiante', 'Profesional'].includes(b.occupation) ? b.occupation : '',
    occupationDetail: optionalText(b.occupationDetail, { max: 60 }),
    zone: optionalText(b.zone, { max: 40 }),
    schedule: optionalText(b.schedule, { max: 30 }),
    clean: optionalText(b.clean, { max: 30 }),
    social: optionalText(b.social, { max: 30 }),
    smoker: optionalText(b.smoker, { max: 30 }),
    pets: { dog: asBool(b.pets?.dog), cat: asBool(b.pets?.cat), accept: asBool(b.pets?.accept) },
    budget: optionalNumber(b.budget, { min: 0, max: 100000, label: 'budget' }) ?? null,
    moveDate: optionalText(b.moveDate, { max: 20 }),
  });
  await db.saveRoommateProfile(record);
  roommates.applyProfile(record);
  res.status(existed ? 200 : 201).json({
    profile: roommates.getProfile(req.user),
    message: existed
      ? '✅ Perfil de roommate actualizado. Los demás usuarios ya ven los cambios.'
      : '✅ ¡Tu perfil de roommate está publicado! Ahora otros usuarios podrán encontrarte y escribirte.',
  });
}));

router.delete('/profile', requireRegistered, asyncHandler(async (req, res) => {
  await db.deleteRoommateProfile(req.user.id);
  roommates.removeProfile(req.user);
  res.json({ message: 'Tu perfil de roommate ya no aparece en las búsquedas.' });
}));

/** GET /api/roommates/:id */
router.get('/:id', (req, res) => {
  res.json(roommates.findById(requireId(req.params.id), req.user));
});

/**
 * POST /api/roommates/:id/messages — escribe a un roommate.
 * Perfil de un usuario real → abre (o retoma) un chat en "Mensajes".
 * Perfil de ejemplo → solo se registra el mensaje.
 */
router.post('/:id/messages', requireRegistered, asyncHandler(async (req, res) => {
  const id = requireId(req.params.id);
  const text = optionalText(req.body?.text, { max: 500 });
  const target = roommates.findById(id, req.user);

  if (target.real) {
    const { conversation, message } = social.buildRoommateChat(req.user, target.userId, text);
    await db.saveConversation(conversation);
    if (message) await db.saveChatMessage(message);
    social.applyChat(conversation, message);
    return res.status(201).json({
      conversationId: conversation.id,
      message: `💬 Mensaje enviado a ${target.name}. Sigue la conversación en Mensajes.`,
    });
  }

  const { roommate, message } = roommates.sendMessage(id, req.plan, text);
  await db.saveMessage(roommate.id, message);
  return res.status(201).json({ message: `💬 Mensaje enviado a ${roommate.name}. Te avisaremos cuando responda.` });
}));

module.exports = router;
