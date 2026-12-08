/**
 * Ubicación real (latitud/longitud) para el mapa de Ciudad de Panamá.
 *
 * Las propiedades solo tienen zona: cada una se coloca alrededor del centro de
 * su barrio siguiendo una espiral (ángulo áureo), así quedan REPARTIDAS por el
 * barrio en lugar de amontonadas en un mismo punto. Es determinista: la misma
 * propiedad cae siempre en el mismo sitio.
 *
 * Coordenadas aproximadas (centros de barrio y estaciones de la Línea 1 del metro).
 */

/** Centro aproximado de cada zona (en tierra) y radio de reparto en grados (~1° ≈ 111 km). */
const ZONES = {
  'Costa del Este': { lat: 9.0145, lng: -79.4705, spread: 0.0022 },
  'San Francisco': { lat: 8.9965, lng: -79.5055, spread: 0.0022 },
  Obarrio: { lat: 8.9882, lng: -79.5245, spread: 0.0016 },
  'El Cangrejo': { lat: 8.9945, lng: -79.5285, spread: 0.0016 },
  'Punta Pacífica': { lat: 8.9822, lng: -79.5112, spread: 0.0010 },
  Bettsilla: { lat: 9.0115, lng: -79.5300, spread: 0.0022 },
  'Vía España': { lat: 9.0010, lng: -79.5180, spread: 0.0018 },
  Clayton: { lat: 9.0030, lng: -79.5790, spread: 0.0026 },
  Albrook: { lat: 8.9765, lng: -79.5525, spread: 0.0020 },
  'Panamá Viejo': { lat: 9.0115, lng: -79.4905, spread: 0.0018 },
};

/** Centro de la ciudad y límites para no perderse arrastrando el mapa. */
const CITY = {
  center: { lat: 8.9990, lng: -79.5130 },
  zoom: 13,
  bounds: [[8.93, -79.62], [9.07, -79.42]],
};

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Punto k-ésimo de una espiral alrededor del centro de la zona. */
function spiral(center, k, spread) {
  const r = spread * Math.sqrt(k + 0.6);
  const angle = k * GOLDEN_ANGLE + 0.7;
  return {
    lat: Number((center.lat + r * Math.sin(angle)).toFixed(6)),
    lng: Number((center.lng + r * Math.cos(angle) * 1.0).toFixed(6)),
  };
}

/** Zona desconocida (p. ej. publicada con un nombre nuevo): se convierten sus x/y del plano lógico 500×400. */
function fromLogical(coords = { x: 250, y: 200 }) {
  const [[south, west], [north, east]] = CITY.bounds;
  return {
    lat: Number((north - (coords.y / 400) * (north - south)).toFixed(6)),
    lng: Number((west + (coords.x / 500) * (east - west)).toFixed(6)),
  };
}

/**
 * Lat/lng de cada propiedad de la lista, repartidas dentro de su zona.
 * @returns {Map<number, {lat, lng}>} id de propiedad → posición
 */
function placeProperties(properties) {
  const byZone = new Map();
  [...properties].sort((a, b) => a.id - b.id).forEach((p) => {
    if (!byZone.has(p.zone)) byZone.set(p.zone, []);
    byZone.get(p.zone).push(p);
  });

  const positions = new Map();
  byZone.forEach((list, zone) => {
    const z = ZONES[zone];
    list.forEach((p, k) => positions.set(p.id, z ? spiral(z, k, z.spread) : fromLogical(p.coords)));
  });
  return positions;
}

/** Estaciones de la Línea 1 del Metro de Panamá (posiciones aproximadas). */
const METRO = [
  ['Albrook', 8.9737, -79.5495], ['5 de Mayo', 8.9616, -79.5398], ['Lotería', 8.9663, -79.5366],
  ['Santo Tomás', 8.9715, -79.5313], ['Iglesia del Carmen', 8.9846, -79.5254], ['Vía Argentina', 8.9912, -79.5262],
  ['Fernández de Córdoba', 9.0019, -79.5199], ['El Ingenio', 9.0105, -79.5130], ['12 de Octubre', 9.0202, -79.5087],
  ['Pueblo Nuevo', 9.0275, -79.5068], ['San Miguelito', 9.0355, -79.5030],
];

/** Servicios de cada capa: cuántos por zona y nombre que se muestra al tocarlos. */
const SERVICE_LAYERS = [
  { key: 'buses', perZone: 2, label: 'Parada de bus' },
  { key: 'schools', perZone: 1, label: 'Escuela' },
  { key: 'supers', perZone: 1, label: 'Supermercado' },
  { key: 'malls', perZone: 1, label: 'Centro comercial', zones: ['Costa del Este', 'San Francisco', 'Albrook', 'Vía España', 'Punta Pacífica'] },
  { key: 'restaurants', perZone: 2, label: 'Restaurante' },
  { key: 'salons', perZone: 1, label: 'Salón de belleza' },
];

let poiCache = null;

/** Puntos de interés por capa, repartidos por los barrios (deterministas). */
function pois() {
  if (poiCache) return poiCache;
  const layers = { metro: METRO.map(([name, lat, lng]) => ({ name: `Metro ${name}`, lat, lng })) };
  SERVICE_LAYERS.forEach((layer, li) => {
    const zones = layer.zones || Object.keys(ZONES);
    layers[layer.key] = zones.flatMap((zone, zi) => {
      const z = ZONES[zone];
      return Array.from({ length: layer.perZone }, (_, i) => {
        // Índices altos de la espiral: quedan alrededor de las propiedades, no encima
        const point = spiral(z, 6 + li * 3 + i * 2 + zi, z.spread * 0.9);
        return { name: `${layer.label} · ${zone}`, ...point };
      });
    });
  });
  poiCache = { city: CITY, layers };
  return poiCache;
}

module.exports = { ZONES, CITY, placeProperties, pois, spiral };
