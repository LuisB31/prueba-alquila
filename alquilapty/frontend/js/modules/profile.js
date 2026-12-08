/**
 * Perfil (Free, Premium y agentes Holding):
 *   • Mis propiedades: las que el usuario tiene en venta y en alquiler.
 *   • Historial: propiedades que alquiló o compró alguna vez.
 */
import { byId, html, setHtml, setText } from '../core/dom.js';
import { api } from '../core/api.js';
import { usd } from '../core/format.js';
import { showLoading, showError, notify, openModal, closeModal } from '../core/ui.js';
import { isRegistered } from './plans.js';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const shortDate = (iso) => { const d = new Date(iso); return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };

const statusBadge = (status) => (status === 'Vendida'
  ? html`<span class="bg-gray-200 text-gray-600 text-[10px] font-bold px-2 py-0.5 rounded-full">Vendida</span>`
  : html`<span class="bg-emerald-100 text-emerald-700 text-[10px] font-bold px-2 py-0.5 rounded-full">Activa</span>`);

/** Acciones de subasta bajo cada propiedad activa: ponerla en subasta o quitarla. */
const auctionActions = (p) => {
  if (p.status === 'Vendida') return '';
  if (p.auction) {
    const a = p.auction;
    const step = Array.isArray(a.schedule) ? ` • rebaja ${a.currentStep}/${a.schedule.length}` : '';
    return html`
      <div class="flex items-center justify-between gap-2 px-2 pb-2 text-[10px]">
        <span class="text-amber-700 font-bold">📉 En subasta${step} • mínimo ${usd(a.minPrice)}</span>
        <button type="button" onclick="App.cancelAuction(${p.id})" class="text-gray-500 hover:text-accent font-bold underline">Quitar subasta</button>
      </div>`;
  }
  return html`
    <div class="px-2 pb-2">
      <button type="button" onclick="App.openAuctionSetup(${p.id})" class="w-full bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 font-bold py-1.5 rounded-xl text-[11px] transition-colors">📉 Poner en subasta</button>
    </div>`;
};

const propertyRow = (p) => html`
  <li class="rounded-2xl ${p.auction ? 'bg-amber-50/50 border border-amber-100' : ''}">
    <button type="button" onclick="App.openPropertyModal(${p.id})" class="w-full flex items-center gap-3 p-2 rounded-2xl hover:bg-gray-50 text-left transition-colors">
      <img src="${p.img}" alt="${p.title}" width="56" height="56" loading="lazy" class="w-14 h-14 rounded-xl object-cover shrink-0">
      <span class="flex-1 min-w-0">
        <span class="block font-bold text-gray-800 text-xs truncate">${p.title}</span>
        <span class="block text-[11px] text-gray-500">📍 ${p.zone} • ${p.type}</span>
        <span class="block text-xs font-extrabold text-primary">${usd(p.price)}${p.txType === 'Alquiler' ? '/mes' : ''}</span>
      </span>
      ${statusBadge(p.status)}
    </button>
    ${auctionActions(p)}
  </li>`;

const emptyRow = (text) => html`<li class="text-[11px] text-gray-400 text-center py-6 border border-dashed border-gray-200 rounded-2xl">${text}</li>`;

const historyRow = (h) => html`
  <li class="flex items-center gap-3 p-3 rounded-2xl border border-gray-100 bg-gray-50">
    <span class="w-10 h-10 rounded-xl flex items-center justify-center text-lg shrink-0 ${h.kind === 'Compra' ? 'bg-amber-100' : 'bg-teal-50'}" aria-hidden="true">${h.kind === 'Compra' ? '🔑' : '🏠'}</span>
    <span class="flex-1 min-w-0">
      <span class="block font-bold text-gray-800 text-xs truncate">${h.title}</span>
      <span class="block text-[11px] text-gray-500">📍 ${h.zone} • ${shortDate(h.date)}</span>
    </span>
    <span class="text-right shrink-0">
      <span class="block text-[10px] font-bold uppercase ${h.kind === 'Compra' ? 'text-amber-700' : 'text-teal-700'}">${h.kind === 'Compra' ? 'Comprada' : 'Alquilada'}</span>
      <span class="block text-xs font-extrabold text-primary">${usd(h.amount)}${h.kind === 'Alquiler' ? '/mes' : ''}</span>
    </span>
  </li>`;

/** Carga y pinta las propiedades del usuario y su historial. */
export async function loadActivity() {
  const venta = byId('profile-props-venta');
  const alquiler = byId('profile-props-alquiler');
  const history = byId('profile-history');
  if (!venta || !isRegistered()) return;

  showLoading(venta);
  showLoading(alquiler);
  showLoading(history);
  try {
    const data = await api.activity();
    setText('profile-count-venta', data.properties.venta.length);
    setText('profile-count-alquiler', data.properties.alquiler.length);
    setText('profile-count-history', data.history.length);
    setHtml(venta, data.properties.venta.length ? data.properties.venta.map(propertyRow) : emptyRow('No tienes propiedades en venta.'));
    setHtml(alquiler, data.properties.alquiler.length ? data.properties.alquiler.map(propertyRow) : emptyRow('No tienes propiedades en alquiler.'));
    setHtml(history, data.history.length ? data.history.map(historyRow) : emptyRow('Todavía no has alquilado ni comprado ninguna propiedad.'));
  } catch (error) {
    if (error?.name === 'AbortError') return;
    showError(venta, error.message, loadActivity);
    setHtml(alquiler, '');
    setHtml(history, '');
  }
}

// ---------------------------------------------------------------------------
// Poner una propiedad propia en subasta inversa
// ---------------------------------------------------------------------------

/** Plan que devolvió la API para la propiedad del modal y opción elegida. */
let auctionPlan = null;
let chosenPct = null;

const suffix = () => (auctionPlan?.txType === 'Alquiler' ? '/mes' : '');

/** Pinta las 5 opciones de rebaja total y la escalera de precios de la elegida. */
function renderAuctionSetup() {
  const option = auctionPlan.options.find((o) => o.pct === chosenPct);
  setHtml(byId('auction-setup-options'), auctionPlan.options.map((o) => html`
    <button type="button" role="radio" aria-checked="${o.pct === chosenPct}" onclick="App.chooseAuctionOption(${o.pct})"
      class="rounded-xl border p-2 text-center transition-colors ${o.pct === chosenPct ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-300' : 'border-gray-200 hover:bg-gray-50'}">
      <span class="block font-extrabold text-amber-700 text-sm">-${o.pct}%</span>
      <span class="block font-bold text-gray-700 text-[11px]">${o.label}</span>
      <span class="block text-[10px] text-gray-400">mín. ${usd(o.minPrice)}</span>
    </button>`));

  const last = option.schedule.length - 1;
  setHtml(byId('auction-setup-ladder'), html`
    <li class="flex items-center justify-between bg-gray-50 rounded-xl px-3 py-2">
      <span class="text-gray-600">🏷️ Precio actual</span><b class="text-primary">${usd(auctionPlan.price)}${suffix()}</b>
    </li>
    ${option.schedule.map((price, i) => html`
      <li class="flex items-center justify-between rounded-xl px-3 py-2 ${i === last ? 'bg-amber-100 border border-amber-300' : 'bg-white border border-gray-100'}">
        <span class="text-gray-600">${i === last ? '🔒' : '📉'} Rebaja ${i + 1} <span class="text-gray-400">(semana ${i + 1})</span>${i === last ? html` <b class="text-amber-800">— precio mínimo</b>` : ''}</span>
        <b class="${i === last ? 'text-amber-800' : 'text-primary'}">${usd(price)}${suffix()}</b>
      </li>`)}`);
  setText('auction-setup-confirm', `🚀 Iniciar subasta (-${option.pct}%, mínimo ${usd(option.minPrice)})`);
}

export async function openAuctionSetup(propertyId) {
  try {
    auctionPlan = await api.auctionPlan(propertyId);
    chosenPct = auctionPlan.options[1]?.pct ?? auctionPlan.options[0].pct; // "Moderada" por defecto
    setText('auction-setup-title', `${auctionPlan.title} • precio actual ${usd(auctionPlan.price)}${suffix()}`);
    renderAuctionSetup();
    openModal('modal-auction-setup');
  } catch (error) {
    notify(error.message, 'error');
  }
}

export function chooseAuctionOption(pct) {
  chosenPct = pct;
  renderAuctionSetup();
}

export async function confirmAuction() {
  if (!auctionPlan) return;
  try {
    const result = await api.startAuction(auctionPlan.propertyId, chosenPct);
    closeModal('modal-auction-setup');
    notify(result.message, 'success');
    loadActivity();
  } catch (error) {
    notify(error.message, 'error');
  }
}

export async function cancelAuction(propertyId) {
  if (!confirm('¿Quitar la subasta? La propiedad volverá a su precio original.')) return;
  try {
    const result = await api.cancelAuction(propertyId);
    notify(result.message, 'success');
    loadActivity();
  } catch (error) {
    notify(error.message, 'error');
  }
}
