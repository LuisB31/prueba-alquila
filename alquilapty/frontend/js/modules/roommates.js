/**
 * Roommates: búsqueda con filtros, perfil de otro usuario y formulario del propio perfil.
 *
 * Cada usuario registrado puede publicar su perfil de roommate: aparece en la
 * búsqueda de los demás (marcado como "Usuario real") y "Enviar mensaje" abre
 * un chat con esa persona en la pestaña Mensajes.
 */
import { byId, html, setHtml, setText, valueOf, isChecked } from '../core/dom.js';
import { api, isSuperseded } from '../core/api.js';
import { usd } from '../core/format.js';
import { notify, openModal, closeModal, showError } from '../core/ui.js';
import { openTab } from './navigation.js';
import { selectChat } from './social.js';

/** Lista actual (la reutiliza "Ver perfil" sin volver a pedirla). */
let results = [];

/** Mi perfil de roommate (null = aún no lo he publicado; undefined = sin cargar). */
let myProfile;

/** Etiqueta pequeña azul con una característica. */
const chip = (text) => html`<span class="bg-blue-50 text-primary text-[10px] font-medium px-2 py-0.5 rounded-md">${text}</span>`;

const roommateCard = (r) => html`
  <article class="bg-white rounded-2xl p-4 shadow-sm border border-gray-200 flex flex-col sm:flex-row gap-4 items-start sm:items-center">
    <img src="${r.avatar}" width="64" height="64" loading="lazy" class="w-16 h-16 rounded-full object-cover border-2 border-gray-100 shrink-0" alt="${r.name}">
    <div class="flex-1 text-xs space-y-1.5 w-full">
      <div class="flex items-center justify-between">
        <h3 class="font-heading font-bold text-gray-800 text-sm">👤 ${r.name}${r.age ? `, ${r.age} años` : ''}
          ${r.real ? html`<span class="ml-1 bg-rose-50 text-rose-600 text-[10px] font-bold px-2 py-0.5 rounded-full align-middle">✨ Usuario real</span>` : ''}</h3>
        <span class="bg-emerald-50 text-emerald-600 font-extrabold px-2.5 py-1 rounded-full text-[11px]">🎯 ${r.compatibility}% compatible</span>
      </div>
      <p class="text-gray-500">${r.occupation === 'Estudiante' ? '🎓' : '💼'} ${r.occupationDetail}</p>
      <p class="text-gray-500"><i class="fas fa-map-marker-alt text-accent" aria-hidden="true"></i> Busca habitación en ${r.zone}${r.budget ? ` · 💰 ${usd(r.budget)}/mes` : ''}</p>
      ${r.about ? html`<p class="text-gray-600 italic line-clamp-2">"${r.about}"</p>` : ''}
      <div class="flex flex-wrap gap-1.5 pt-1">
        ${chip(`🧹 ${r.clean}`)}${chip(`🕐 ${r.schedule}`)}${chip(`🎉 ${r.social}`)}
        ${chip(`🐾 ${r.pets ? 'Con mascota' : 'Sin mascota'}`)}${chip(`🚬 ${r.smoker}`)}
      </div>
      <div class="flex gap-2 pt-2">
        <button type="button" data-profile="${r.id}" class="flex-1 bg-gray-100 hover:bg-gray-200 text-primary font-bold py-1.5 rounded-xl text-[11px] transition-colors">Ver perfil</button>
        <button type="button" data-message="${r.id}" class="flex-1 bg-secondary hover:bg-teal-400 text-primary font-bold py-1.5 rounded-xl text-[11px] transition-colors">Enviar mensaje</button>
      </div>
    </div>
  </article>`;

/** Lee los filtros y pide la lista (ordenada por compatibilidad) a la API. */
export async function renderRoommateResults() {
  const list = byId('rm-results-list');
  if (!list) return;
  loadMyProfile();

  try {
    const { total, items } = await api.listRoommates({
      gender: valueOf('rm-filter-gender'),
      age: valueOf('rm-filter-age'),
      occupation: valueOf('rm-filter-occupation'),
      schedule: valueOf('rm-filter-schedule'),
      pets: isChecked('rm-filter-pets'),
    });
    results = items;

    const s = total === 1 ? '' : 's';
    setText('rm-results-count', `${total} roommate${s} compatible${s} encontrado${s}`);

    if (!total) {
      setHtml(list, html`
        <div class="bg-white rounded-2xl p-8 text-center shadow-sm border border-gray-200 space-y-2">
          <span class="text-3xl block" aria-hidden="true">🤷</span>
          <p class="text-xs text-gray-500">No encontramos roommates con esos filtros. Intenta ajustar tu búsqueda.</p>
        </div>`);
      return;
    }

    setHtml(list, items.map(roommateCard));
    list.querySelectorAll('[data-profile]').forEach((b) => b.addEventListener('click', () => viewRoommateProfile(Number(b.dataset.profile))));
    list.querySelectorAll('[data-message]').forEach((b) => b.addEventListener('click', () => contactRoommate(Number(b.dataset.message))));
  } catch (error) {
    if (!isSuperseded(error)) showError(list, error.message, renderRoommateResults);
  }
}

export function viewRoommateProfile(id) {
  const r = results.find((x) => x.id === id);
  if (!r) return;
  setHtml(byId('modal-roommate-profile-content'), html`
    <div class="text-center">
      <img src="${r.avatar}" width="80" height="80" class="w-20 h-20 rounded-full object-cover border-4 border-secondary mx-auto mb-2" alt="${r.name}">
      <h3 class="font-heading font-bold text-primary text-base">${r.name}${r.age ? `, ${r.age} años` : ''}</h3>
      <p class="text-gray-500">${r.occupationDetail}</p>
      <span class="bg-emerald-50 text-emerald-600 font-extrabold px-2.5 py-1 rounded-full text-[11px] inline-block mt-2">🎯 ${r.compatibility}% compatible contigo</span>
    </div>
    <div class="grid grid-cols-2 gap-2 pt-3 border-t">
      <div>🧹 Limpieza: <b>${r.clean}</b></div>
      <div>🕐 Horario: <b>${r.schedule}</b></div>
      <div>🎉 Vida social: <b>${r.social}</b></div>
      <div>🚬 <b>${r.smoker}</b></div>
      <div>🐾 Mascotas: <b>${r.pets ? 'Sí' : 'No'}</b></div>
      <div>💰 Presupuesto: <b>${r.budget ? `${usd(r.budget)}/mes` : 'A convenir'}</b></div>
      ${r.moveDate ? html`<div>📅 Mudanza: <b>${r.moveDate}</b></div>` : ''}
    </div>
    ${r.about ? html`<p class="text-gray-600 pt-2 border-t">📝 ${r.about}</p>` : ''}
    <p class="text-gray-500 pt-2 border-t"><i class="fas fa-map-marker-alt text-accent" aria-hidden="true"></i> Busca habitación en ${r.zone}</p>
    <button type="button" id="rm-modal-message" class="w-full bg-secondary hover:bg-teal-400 text-primary font-bold py-2.5 rounded-xl mt-2 transition-colors">💬 Enviar mensaje</button>`);
  byId('rm-modal-message').addEventListener('click', () => { closeModal('modal-roommate-profile'); contactRoommate(id); });
  openModal('modal-roommate-profile');
}

export async function contactRoommate(id) {
  try {
    const result = await api.messageRoommate(id, '¡Hola! Vi tu perfil de roommate en AlquilaPTY y me gustaría contactarte.');
    notify(result.message, 'success');
    if (result.conversationId) {
      // Perfil de un usuario real: seguimos la conversación en Mensajes
      openTab('mensajes');
      await selectChat(result.conversationId);
    }
  } catch (error) {
    notify(error.message, 'error');
  }
}

/** Alterna entre "Buscar roommates" y "Mi perfil de roommate". */
export function toggleRoommateView(view) {
  byId('rm-view-search').classList.toggle('hidden', view !== 'search');
  byId('rm-view-profile').classList.toggle('hidden', view !== 'profile');
  byId('rm-my-status')?.classList.toggle('hidden', view !== 'search');

  const buttons = { search: byId('rm-tab-btn-search'), profile: byId('rm-tab-btn-profile') };
  Object.entries(buttons).forEach(([name, btn]) => {
    const active = name === view;
    btn.classList.toggle('bg-white', active);
    btn.classList.toggle('text-primary', active);
    btn.classList.toggle('shadow-sm', active);
    btn.classList.toggle('font-bold', active);
    btn.classList.toggle('text-gray-500', !active);
    btn.classList.toggle('font-medium', !active);
  });
  if (view === 'search') renderRoommateResults();
  else loadMyProfile();
}

/** Aviso sobre la búsqueda: invita a crear el perfil o confirma que ya está publicado. */
function renderMyStatus() {
  const box = byId('rm-my-status');
  if (!box) return;
  setHtml(box, myProfile
    ? html`<div class="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 flex items-center justify-between gap-3 text-xs">
        <span class="text-emerald-800">✅ <b>Tu perfil de roommate está publicado.</b> Otros usuarios pueden encontrarte y escribirte.</span>
        <button type="button" onclick="App.toggleRoommateView('profile')" class="bg-white border border-emerald-300 text-emerald-700 font-bold px-3 py-1.5 rounded-xl shrink-0 hover:bg-emerald-100">✏️ Editar</button>
      </div>`
    : html`<div class="bg-rose-50 border border-rose-200 rounded-2xl p-3 flex items-center justify-between gap-3 text-xs">
        <span class="text-rose-800">🙋 <b>¿Tienes habitación o buscas compañero?</b> Crea tu perfil para que otros te encuentren.</span>
        <button type="button" onclick="App.toggleRoommateView('profile')" class="bg-accent hover:bg-red-500 text-white font-bold px-3 py-1.5 rounded-xl shrink-0">➕ Crear mi perfil</button>
      </div>`);

  setText('rm-form-title', myProfile ? '✏️ Edita tu perfil de roommate' : '🙋 Crea tu perfil de roommate');
  setText('rm-submit', myProfile ? '💾 Guardar cambios' : '🚀 Publicar mi perfil');
  byId('rm-delete')?.classList.toggle('hidden', !myProfile);
}

const setValue = (id, value) => { const el = byId(id); if (el) el.value = value ?? ''; };
const setChecked = (id, on) => { const el = byId(id); if (el) el.checked = Boolean(on); };
const setRadio = (name, value) => {
  const input = value && document.querySelector(`input[name="${name}"][value="${CSS.escape(value)}"]`);
  if (input) input.checked = true;
};

/** Rellena el formulario con mi perfil guardado. */
function fillForm(p) {
  if (!p) return;
  setValue('rm-about', p.about);
  setValue('rm-age', p.age);
  setValue('rm-gender', p.gender);
  if (p.occupation) setValue('rm-occupation', p.occupation);
  setValue('rm-occupation-detail', p.occupationDetail);
  if (p.zone) setValue('rm-zone', p.zone);
  setRadio('rm-schedule', p.schedule);
  setRadio('rm-clean', p.clean);
  setRadio('rm-social', p.social);
  setRadio('rm-smoker', p.smoker);
  setChecked('rm-pet-dog', p.pets?.dog);
  setChecked('rm-pet-cat', p.pets?.cat);
  setChecked('rm-pet-accept', p.pets?.accept);
  setValue('rm-budget', p.budget);
  setValue('rm-movedate', p.moveDate);
}

/** Pide mi perfil al servidor (también al cambiar de cuenta) y actualiza aviso y formulario. */
export async function loadMyProfile() {
  try {
    const { profile } = await api.getRoommateProfile();
    const hadProfile = Boolean(myProfile);
    myProfile = profile;
    // Sin perfil guardado no se toca el formulario (el usuario puede estar escribiendo);
    // solo se limpia si antes había uno (cambio de cuenta o perfil eliminado).
    if (profile) fillForm(profile);
    else if (hadProfile) byId('roommate-profile-form')?.reset();
  } catch {
    myProfile = null; // visitante o sin conexión: se muestra la invitación a crearlo
  }
  renderMyStatus();
}

export async function deleteRoommateProfile() {
  if (!confirm('¿Dejar de mostrar tu perfil de roommate a los demás usuarios?')) return;
  try {
    const result = await api.deleteRoommateProfile();
    notify(result.message, 'success');
    myProfile = null;
    byId('roommate-profile-form')?.reset();
    toggleRoommateView('search');
  } catch (error) {
    notify(error.message, 'error');
  }
}

/** Valor del radio seleccionado dentro del formulario de perfil. */
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value ?? '';

export async function saveRoommateProfile(event) {
  event.preventDefault();
  try {
    const result = await api.saveRoommateProfile({
      about: valueOf('rm-about'),
      age: valueOf('rm-age'),
      gender: valueOf('rm-gender'),
      occupation: valueOf('rm-occupation'),
      occupationDetail: valueOf('rm-occupation-detail'),
      zone: valueOf('rm-zone'),
      schedule: radio('rm-schedule'),
      clean: radio('rm-clean'),
      social: radio('rm-social'),
      smoker: radio('rm-smoker'),
      pets: { dog: isChecked('rm-pet-dog'), cat: isChecked('rm-pet-cat'), accept: isChecked('rm-pet-accept') },
      budget: valueOf('rm-budget'),
      moveDate: valueOf('rm-movedate'),
    });
    notify(result.message, 'success');
    myProfile = result.profile;
    toggleRoommateView('search');
  } catch (error) {
    notify(error.message, 'error');
  }
}
