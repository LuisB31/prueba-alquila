/**
 * Mapa interactivo de Ciudad de Panamá (Leaflet + OpenStreetMap).
 *
 *   • Acercar/alejar: rueda del ratón, doble clic, pellizco o botones + / −.
 *   • Moverse: arrastrar. "Ver toda la ciudad" vuelve a la vista inicial.
 *   • Pines: propiedades repartidas dentro de su barrio (lat/lng desde la API).
 *   • Capas: metro, buses, escuelas… (se encienden/apagan sin pedir nada a la API).
 *
 * Qué pide a la API y cuándo:
 *   • Pines  → GET /api/map/pins   (al cambiar tipo/habitaciones/precio)
 *   • Capas  → GET /api/map/pois   (una sola vez; son fijas)
 */
import { byId, html, setHtml, setText, valueOf, isChecked, debounce } from '../core/dom.js';
import { api, isSuperseded } from '../core/api.js';
import { DEBOUNCE_MS } from '../core/config.js';
import { usd } from '../core/format.js';
import { notify } from '../core/ui.js';

/** Capas de servicios: id del checkbox, clave en la API, color y radio del punto. */
const LAYERS = [
  { checkbox: 'layer-metro', key: 'metro', color: '#ef4444', size: 6 },
  { checkbox: 'layer-buses', key: 'buses', color: '#f97316', size: 4 },
  { checkbox: 'layer-schools', key: 'schools', color: '#eab308', size: 5 },
  { checkbox: 'layer-supers', key: 'supers', color: '#22c55e', size: 5 },
  { checkbox: 'layer-malls', key: 'malls', color: '#a855f7', size: 6 },
  { checkbox: 'layer-restaurants', key: 'restaurants', color: '#f43f5e', size: 4 },
  { checkbox: 'layer-salons', key: 'salons', color: '#ec4899', size: 4 },
];

const FALLBACK_CITY = { center: { lat: 8.999, lng: -79.518 }, zoom: 13, bounds: [[8.93, -79.62], [9.07, -79.42]] };

let leafletMap = null;
let pinLayer = null;
let poiLayers = {};     // clave de capa → L.layerGroup
let pois = null;        // respuesta de /api/map/pois
let pins = [];

/** Color del pin: turquesa alquiler, coral venta, morado subasta. */
const pinColor = (pin) => (pin.hasAuction ? '#a855f7' : pin.txType === 'Alquiler' ? '#40E0D0' : '#FF6B6B');

/** Contenido del popup de una propiedad (como elemento: Leaflet no recibe nuestro HTML seguro). */
function popupFor(pin) {
  const el = document.createElement('div');
  el.className = 'w-52 text-xs';
  setHtml(el, html`
    <div class="relative h-24 rounded-xl overflow-hidden mb-2">
      <img src="${pin.img}" width="208" height="96" class="w-full h-full object-cover" alt="${pin.title}">
      <span class="absolute top-1 left-1 bg-primary/90 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">${pin.hasAuction ? 'Subasta' : pin.txType}</span>
    </div>
    <h3 class="font-bold text-gray-800 text-[11px] line-clamp-1">${pin.title}</h3>
    <p class="text-gray-500 text-[10px]">📍 ${pin.zone} · ${pin.bedrooms} hab.</p>
    <p class="text-primary font-extrabold text-xs">${usd(pin.price)}${pin.txType === 'Alquiler' ? '/mes' : ''}</p>
    <button type="button" data-open="${pin.id}" class="mt-1 w-full bg-primary text-white font-bold py-1.5 rounded-lg text-[10px]">Ver Detalles</button>`);
  el.querySelector('[data-open]').addEventListener('click', () => window.App.openPropertyModal(pin.id));
  return el;
}

/** Crea el mapa la primera vez (necesita el contenedor visible para medirse). */
async function ensureMap() {
  const container = byId('map-leaflet');
  if (!container) return false;
  if (!window.L) {
    setHtml(container, html`<div class="h-full flex items-center justify-center text-xs text-gray-500 p-6 text-center">No se pudo cargar el mapa. Revisa tu conexión y recarga la página.</div>`);
    return false;
  }
  if (!pois) {
    try { pois = await api.mapPois(); } catch (error) { notify(error.message, 'error'); return false; }
  }
  if (leafletMap) {
    leafletMap.invalidateSize(); // la pestaña estaba oculta: recalcula el tamaño
    return true;
  }

  const city = pois.city || FALLBACK_CITY;
  leafletMap = window.L.map(container, {
    center: [city.center.lat, city.center.lng],
    zoom: city.zoom,
    minZoom: 12,
    maxZoom: 18,
    maxBounds: city.bounds,
    maxBoundsViscosity: 0.8,
    zoomControl: true,
  });
  window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(leafletMap);

  // Capas de servicios (una por tipo); se muestran u ocultan con los checkboxes
  LAYERS.forEach((layer) => {
    const group = window.L.layerGroup();
    (pois.layers[layer.key] || []).forEach((poi) => {
      window.L.circleMarker([poi.lat, poi.lng], {
        radius: layer.size, color: '#ffffff', weight: 1.5, fillColor: layer.color, fillOpacity: 0.9,
      }).bindTooltip(poi.name, { direction: 'top' }).addTo(group);
    });
    poiLayers[layer.key] = group;
  });

  pinLayer = window.L.layerGroup().addTo(leafletMap);
  return true;
}

/** Pide los pines con los filtros actuales y redibuja. */
export async function refreshMap() {
  const type = valueOf('map-filter-type');
  const bedrooms = valueOf('map-filter-bedrooms');
  try {
    pins = await api.mapPins({
      type: type !== 'todos' ? type : undefined,
      bedrooms: bedrooms !== 'todos' ? bedrooms : undefined,
      maxPrice: valueOf('map-filter-price'),
    });
    drawMapCanvas();
  } catch (error) {
    if (!isSuperseded(error)) notify(error.message, 'error');
  }
}

export const refreshMapDebounced = debounce(refreshMap, DEBOUNCE_MS);

export function updateMapPriceLabel(value) {
  setText('map-price-label', usd(value));
}

/**
 * Pinta capas activas y pines. No hace peticiones (salvo la primera vez, para las capas).
 * Conserva el nombre de la versión en canvas: lo usan los checkboxes del HTML.
 */
export async function drawMapCanvas() {
  if (!(await ensureMap())) return;

  LAYERS.forEach((layer) => {
    const group = poiLayers[layer.key];
    if (isChecked(layer.checkbox)) group.addTo(leafletMap);
    else group.remove();
  });

  pinLayer.clearLayers();
  pins.filter((pin) => pin.lat && pin.lng).forEach((pin) => {
    window.L.circleMarker([pin.lat, pin.lng], {
      radius: 9, color: '#ffffff', weight: 2.5, fillColor: pinColor(pin), fillOpacity: 1,
    })
      .bindTooltip(`${pin.title.split(' - ')[0]} · ${usd(pin.price)}${pin.txType === 'Alquiler' ? '/mes' : ''}`, { direction: 'top', offset: [0, -8] })
      .bindPopup(() => popupFor(pin), { minWidth: 208, maxWidth: 240 })
      .addTo(pinLayer);
  });
}

/** "Ver toda la ciudad": vuelve a la vista inicial. */
export function resetMapView() {
  if (!leafletMap) return;
  const city = pois?.city || FALLBACK_CITY;
  leafletMap.setView([city.center.lat, city.center.lng], city.zoom);
}

/** Compatibilidad: el antiguo mapa en canvas recibía clics; Leaflet ya los gestiona. */
export function handleMapClick() {}

/** "Cercanos a mí": pide la ubicación al navegador y lista propiedades. */
export function locateNearMe() {
  if (!navigator.geolocation) {
    notify('Tu navegador no soporta geolocalización.', 'error');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    async () => {
      try {
        const nearest = await api.nearbyProperties();
        notify(`📍 Propiedades cercanas a tu ubicación actual:\n${nearest.map((p) => `• ${p.title} (${p.nearby.metro.dist} del metro)`).join('\n')}`);
      } catch (error) {
        notify(error.message, 'error');
      }
    },
    () => notify('No se pudo obtener tu ubicación. Verifica los permisos del navegador.', 'error')
  );
}
