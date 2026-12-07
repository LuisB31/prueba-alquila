/**
 * Lógica de "Roommates": búsqueda con filtros, perfiles y mensajes.
 *
 * La lista que se busca junta dos fuentes:
 *   • Los perfiles de ejemplo de data/roommates.json (ids 1, 2, 3…).
 *   • Los perfiles que guardan los usuarios registrados (`store.roommateProfiles`,
 *     uno por usuario). Se muestran con id `USER_PROFILE_BASE + userId` para que
 *     no choquen con los de ejemplo, y cada usuario no ve el suyo en la búsqueda.
 */
const store = require('./store');
const { HttpError } = require('../middleware/errors');

/** Los perfiles de usuarios se exponen con id = USER_PROFILE_BASE + id del usuario. */
const USER_PROFILE_BASE = 100000;

/** Rango de edad a partir del valor del filtro ("18-25", "26-35", "36+"). */
const AGE_RANGES = {
  '18-25': (age) => age >= 18 && age <= 25,
  '26-35': (age) => age >= 26 && age <= 35,
  '36+': (age) => age >= 36,
};

const findUser = (id) => store.users.find((u) => u.id === id) || null;
const profileOf = (userId) => store.roommateProfiles.find((p) => p.userId === userId) || null;

/** ¿Tiene mascota? (perro o gato) */
const hasPet = (p) => Boolean(p.pets?.dog || p.pets?.cat);

/**
 * Compatibilidad (40–99 %) entre el perfil de quien busca y otro perfil.
 * Sin perfil propio no hay con qué comparar: se usa un valor neutro.
 */
function compatibility(mine, other) {
  if (!mine) return 70;
  let score = 40;
  if (mine.schedule && mine.schedule === other.schedule) score += 15;
  if (mine.clean && mine.clean === other.clean) score += 15;
  if (mine.social && mine.social === other.social) score += 10;
  if (mine.smoker && mine.smoker === other.smoker) score += 10;
  // Mascotas: chocan si uno tiene y el otro no las acepta
  const otherHas = typeof other.pets === 'boolean' ? other.pets : hasPet(other);
  const otherAccepts = typeof other.pets === 'boolean' ? true : Boolean(other.pets?.accept);
  if (!((hasPet(mine) && !otherAccepts) || (otherHas && !mine.pets?.accept))) score += 5;
  if (mine.budget && other.budget && Math.abs(mine.budget - other.budget) <= 100) score += 5;
  return Math.min(99, score);
}

/** Perfil de un usuario con la misma forma que los de ejemplo (para la tarjeta y el modal). */
function toRoommate(profile, viewerProfile) {
  const user = findUser(profile.userId);
  return {
    id: USER_PROFILE_BASE + profile.userId,
    userId: profile.userId,
    real: true,
    name: user ? user.firstName : 'Usuario',
    age: profile.age || null,
    gender: profile.gender || '',
    occupation: profile.occupation || '',
    occupationDetail: profile.occupationDetail || profile.occupation || 'Miembro de AlquilaPTY',
    zone: profile.zone || 'Ciudad de Panamá',
    budget: profile.budget || 0,
    clean: profile.clean || 'Ordenado',
    schedule: profile.schedule || 'Normal',
    social: profile.social || 'Tranquilo',
    pets: hasPet(profile),
    acceptsPets: Boolean(profile.pets?.accept),
    smoker: profile.smoker || 'No fumador',
    about: profile.about || '',
    moveDate: profile.moveDate || '',
    avatar: user?.avatar || '',
    compatibility: compatibility(viewerProfile, profile),
    savedAt: profile.savedAt,
  };
}

/** Todos los perfiles visibles para `viewer` (los de usuarios primero, sin el suyo). */
function allFor(viewer) {
  const mine = viewer ? profileOf(viewer.id) : null;
  const real = store.roommateProfiles
    .filter((p) => !viewer || p.userId !== viewer.id)
    .filter((p) => findUser(p.userId))
    .map((p) => toRoommate(p, mine));
  return [...real, ...store.roommates];
}

/**
 * @param {object} f { gender, age, occupation, schedule, petsOnly }
 * @param {object|null} viewer Usuario que busca (no ve su propio perfil).
 * @returns {object[]} Roommates ordenados por compatibilidad (mayor primero).
 */
function search(f = {}, viewer = null) {
  return allFor(viewer)
    .filter((r) => {
      if (f.gender && f.gender !== 'cualquiera' && r.gender !== f.gender) return false;
      if (f.occupation && f.occupation !== 'todas' && r.occupation !== f.occupation) return false;
      if (f.schedule && f.schedule !== 'todos' && r.schedule !== f.schedule) return false;
      if (f.petsOnly && !r.pets) return false;
      if (f.age && AGE_RANGES[f.age] && !AGE_RANGES[f.age](r.age)) return false;
      return true;
    })
    .sort((a, b) => b.compatibility - a.compatibility);
}

function findById(id, viewer = null) {
  if (id > USER_PROFILE_BASE) {
    const profile = profileOf(id - USER_PROFILE_BASE);
    if (profile && findUser(profile.userId)) return toRoommate(profile, viewer ? profileOf(viewer.id) : null);
  } else {
    const roommate = store.roommates.find((r) => r.id === id);
    if (roommate) return roommate;
  }
  throw new HttpError(404, `No existe el roommate #${id}.`);
}

/** Perfil de roommate del usuario (null si aún no lo creó). */
function getProfile(user) {
  const profile = profileOf(user.id);
  if (!profile) return null;
  const { userId, plan, ...data } = profile;
  return data;
}

/** Prepara el perfil de roommate del usuario (lo aplica `applyProfile` tras guardarlo en la BD). */
function buildProfile(user, profile) {
  return { userId: user.id, plan: user.plan, ...profile, savedAt: new Date().toISOString() };
}

function applyProfile(record) {
  const index = store.roommateProfiles.findIndex((p) => p.userId === record.userId);
  if (index >= 0) store.roommateProfiles[index] = record;
  else store.roommateProfiles.push(record);
  return record;
}

/** Deja de publicar el perfil del usuario. */
function removeProfile(user) {
  store.roommateProfiles = store.roommateProfiles.filter((p) => p.userId !== user.id);
}

/** Registra un mensaje dirigido a un roommate de ejemplo. */
function sendMessage(roommateId, fromPlan, text) {
  const roommate = findById(roommateId);
  const id = Math.max(0, ...store.messages.map((m) => m.id)) + 1;
  const message = { id, to: roommate.name, fromPlan, text, sentAt: new Date().toISOString() };
  store.messages.push(message);
  return { roommate, message };
}

module.exports = {
  USER_PROFILE_BASE, search, findById, getProfile, buildProfile, applyProfile, removeProfile, sendMessage, compatibility,
};
