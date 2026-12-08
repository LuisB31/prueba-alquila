/**
 * Asistente inmobiliario (basado en reglas, sin servicios externos).
 *
 * Entiende lo que escribe la persona aunque no use las palabras exactas:
 *   1. Normaliza el texto (minúsculas, sin tildes ni signos).
 *   2. Compara cada palabra con un vocabulario de temas usando coincidencia
 *      aproximada (tolera errores de tipeo: "rommies", "subastas", "premiun"…).
 *   3. Elige el tema con mejor puntaje y responde con datos reales de la app.
 *
 * También reconoce búsquedas ("apartamento en Obarrio por menos de 1500"),
 * zonas ("¿cuánto cuesta vivir en Clayton?") y propiedades por su título.
 *
 * Es el punto único donde conectar un modelo de lenguaje real en el futuro:
 * basta con reemplazar el cuerpo de `reply()` (la ruta y el frontend no cambian).
 */
const store = require('./store');
const finance = require('./finance.service');
const { PLAN_PRICES, PUBLISH_LIMITS, POINTS, HOLDING_TEAM_LIMIT } = require('../config');

const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

// ---------------------------------------------------------------------------
// Texto: normalización y coincidencia aproximada
// ---------------------------------------------------------------------------

/** "¿Qué SIGNIFICA roommates?" → "que significa roommates" */
function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9$.,\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const tokenize = (text) => normalize(text).replace(/[.,]/g, ' ').split(' ').filter(Boolean);

/** Distancia de edición (cuántas letras hay que cambiar para pasar de a a b). */
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/**
 * Palabras comunes que NO se comparan de forma aproximada: se parecen a palabras
 * clave pero significan otra cosa ("cuanto" ≈ "cuarto", "venta" ≈ "renta").
 */
const NO_FUZZY = new Set(['cuanto', 'cuanta', 'cuantos', 'cuantas', 'cuesta', 'cuestan', 'como', 'para', 'esta', 'este', 'esto',
  'donde', 'tiene', 'tienen', 'tengo', 'quiero', 'puedo', 'puede', 'hacer', 'venta', 'renta', 'vende', 'vivir', 'cerca', 'cuarto',
  'casa', 'cosa', 'caso', 'mismo', 'algo', 'pero', 'porque', 'sobre', 'entre', 'hasta', 'desde', 'mucho', 'menos', 'plan', 'plano']);

/** ¿La palabra escrita "se parece" a la palabra clave? */
function similar(word, key) {
  if (word === key) return true;
  if (NO_FUZZY.has(word) || NO_FUZZY.has(key)) return false;
  if (key.length >= 5 && word.length >= 5 && (word.startsWith(key) || key.startsWith(word))) return true; // plurales, conjugaciones
  if (key.length < 4) return false;
  return editDistance(word, key) <= (key.length >= 8 ? 2 : 1);
}

/**
 * Puntaje de un tema: cada palabra clave (o frase) encontrada suma.
 * Las frases ("crear cuenta") deben aparecer completas; las palabras sueltas
 * se comparan de forma aproximada.
 */
function scoreKeywords(tokens, text, keywords) {
  let score = 0;
  keywords.forEach((k) => {
    const key = normalize(k);
    if (key.includes(' ')) {
      if (text.includes(key)) score += 2;
    } else if (tokens.some((t) => similar(t, key))) {
      score += 1;
    }
  });
  return score;
}

// ---------------------------------------------------------------------------
// Datos de la app usados en las respuestas
// ---------------------------------------------------------------------------

const ZONES = () => [...new Set(store.properties.map((p) => p.zone))];
const TYPES = {
  Apartamento: ['apartamento', 'apartamentos', 'apto', 'aptos', 'depa', 'departamento', 'piso'],
  Casa: ['casa', 'casas', 'vivienda'],
  'Habitación': ['habitacion', 'cuarto', 'recamara'],
  Estudio: ['estudio', 'monoambiente', 'loft'],
  Oficina: ['oficina', 'oficinas'],
  Local: ['local', 'locales', 'comercial'],
};

/** Zona mencionada (tolera errores: "costa del estE", "cangreho", "clayon"). */
function findZone(tokens, text) {
  return ZONES().find((zone) => {
    const z = normalize(zone);
    if (text.includes(z)) return true;
    const parts = z.split(' ').filter((w) => !['el', 'la', 'del', 'de'].includes(w));
    return parts.length > 0 && parts.every((part) => tokens.some((t) => similar(t, part)));
  });
}

const TYPE_PLURALS = { Apartamento: 'apartamentos', Casa: 'casas', 'Habitación': 'habitaciones', Estudio: 'estudios', Oficina: 'oficinas', Local: 'locales' };

function findType(tokens, { bedrooms } = {}) {
  return Object.keys(TYPES).find((type) => {
    if (type === 'Habitación' && bedrooms) return false; // "2 habitaciones" = dormitorios, no el tipo "Habitación"
    return TYPES[type].some((k) => tokens.some((t) => similar(t, k) || (k.length >= 5 && t === `${k}es`)));
  });
}

/** "menos de 1500", "hasta $200,000", "por 900" → número. Ignora "2 habitaciones". */
function findMaxPrice(text) {
  const m = text.match(/(?:menos de|hasta|maximo|max|por|presupuesto(?: de)?|\$)\s*\$?\s*(\d[\d,.]*)\s*(k|mil)?/);
  if (!m) return undefined;
  let n = Number(m[1].replace(/[,.](?=\d{3}\b)/g, '').replace(',', '.'));
  if (m[2]) n *= 1000;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function findBedrooms(text) {
  const m = text.match(/(\d+)\s*(?:habitaciones|habitacion|cuartos|cuarto|recamaras|recamara|hab)\b/);
  return m ? Number(m[1]) : undefined;
}

function findTx(tokens) {
  const rent = ['alquiler', 'alquilar', 'alquilo', 'rentar', 'renta', 'arrendar', 'arriendo'];
  const buy = ['comprar', 'compra', 'venta', 'vender', 'adquirir'];
  // Primero coincidencias exactas ("venta" no debe leerse como "renta")
  if (tokens.some((t) => buy.includes(t))) return 'Venta';
  if (tokens.some((t) => rent.includes(t))) return 'Alquiler';
  if (tokens.some((t) => rent.some((k) => similar(t, k)))) return 'Alquiler';
  if (tokens.some((t) => buy.some((k) => similar(t, k)))) return 'Venta';
  return undefined;
}

const priceText = (p) => `${money(p.price)}${p.txType === 'Alquiler' ? '/mes' : ''}`;
const listLine = (p) => `• ${p.title} — ${p.zone}, ${p.bedrooms} hab., ${priceText(p)}`;

/** Busca una propiedad cuyo título aparezca en el mensaje. */
function findMentionedProperty(text) {
  return store.properties.find((p) => text.includes(normalize(p.title)));
}

/** Respuesta sobre una propiedad concreta, con datos reales del catálogo. */
function describeProperty(p) {
  const base = `${p.title}: ${p.type.toLowerCase()} de ${p.bedrooms} hab. y ${p.bathrooms} baños (${p.sqm} m²) en ${p.zone}, ` +
    `a ${priceText(p)}.`;
  if (p.txType !== 'Venta') {
    return `${base} Con mantenimiento y servicios estimados, el gasto mensual total ronda ${money(finance.monthlyCost(p).total)}.`;
  }
  const a = finance.investmentAnalysis(p);
  return `${base} Proyección de plusvalía a 5 años: ${money(a.projections.y5)} (+${a.appreciation5yPct}%). ` +
    `Con 20% de inicial a 30 años, la cuota estimada es ${money(a.mortgage.monthlyPayment)}/mes.`;
}

/** Resumen de precios de una zona. */
function zoneSummary(zone) {
  const inZone = store.properties.filter((p) => p.zone === zone && !p.soldTo);
  const rents = inZone.filter((p) => p.txType === 'Alquiler').map((p) => p.price);
  const sales = inZone.filter((p) => p.txType === 'Venta').map((p) => p.price);
  const parts = [];
  const range = (list) => (Math.min(...list) === Math.max(...list) ? `a ${money(list[0])}` : `desde ${money(Math.min(...list))} hasta ${money(Math.max(...list))}`);
  if (rents.length) parts.push(`alquiler ${range(rents)} al mes`);
  if (sales.length) parts.push(`venta ${range(sales)}`);
  if (!parts.length) return `Ahora mismo no hay propiedades disponibles en ${zone}. Prueba con una zona cercana o activa una alerta.`;
  return `En ${zone} hay ${inZone.length} propiedad${inZone.length === 1 ? '' : 'es'} disponible${inZone.length === 1 ? '' : 's'}: ${parts.join(' y ')}. ` +
    'Puedes verlas en Inicio filtrando por la zona o en el Mapa.';
}

// ---------------------------------------------------------------------------
// Temas que el asistente sabe explicar
// ---------------------------------------------------------------------------

const TOPICS = [
  {
    id: 'roommates',
    keywords: ['roommate', 'roommates', 'roomie', 'roomies', 'rommie', 'rommate', 'roomate', 'compañero', 'compañera', 'compañeros',
      'compartir', 'compartido', 'compartida', 'matching', 'cuarto compartido', 'habitacion compartida', 'vivir con alguien', 'compi'],
    answer: () => {
      const real = store.roommateProfiles.length;
      return 'Un "roommate" es un compañero o compañera con quien compartes vivienda y gastos (alquiler, luz, internet…). ' +
        'En AlquilaPTY, la sección Roommates te ayuda a encontrarlo: ' +
        '1) entra a "Mi Perfil de Roommate", llena tus hábitos (horario, limpieza, mascotas, presupuesto, zona) y publícalo; ' +
        '2) en "Buscar Roommates" filtra por género, edad, ocupación y horario: te mostramos el % de compatibilidad contigo; ' +
        '3) con "Enviar mensaje" le escribes y siguen la conversación en Mensajes.' +
        (real ? ` Ahora mismo hay ${real} perfil${real === 1 ? '' : 'es'} de usuarios publicados.` : '');
    },
  },
  {
    id: 'subastas',
    keywords: ['subasta', 'subastas', 'inversa', 'rebaja', 'rebajas', 'remate', 'puja', 'pujar', 'ofertar', 'baja de precio', 'precio baja'],
    answer: () => {
      const active = store.properties.filter((p) => p.auction && !p.soldTo).length;
      return `Una subasta inversa es una venta donde el precio BAJA cada semana hasta llegar al mínimo del dueño. Hay ${active} activas. ` +
        'Como comprador, puedes comprar al precio actual, esperar la siguiente rebaja o enviar una oferta confidencial (nunca por debajo del mínimo). ' +
        'Como dueño, desde tu Perfil pulsa "Poner en subasta" en una de tus propiedades: eliges cuánto rebajar en total (5% a 25%) ' +
        'y la página arma 5 rebajas semanales; la última es tu precio mínimo.';
    },
  },
  {
    id: 'planes',
    keywords: ['plan', 'planes', 'premium', 'free', 'gratis', 'gratuito', 'holding', 'suscripcion', 'membresia', 'mensualidad',
      'cuanto cuesta la app', 'cuanto cuesta premium', 'precio del plan', 'inmobiliaria', 'empresa'],
    answer: () => `Hay 3 planes: Free (${money(PLAN_PRICES.free)}, hasta ${PUBLISH_LIMITS.free} propiedades publicadas), ` +
      `Premium (${money(PLAN_PRICES.premium)}/mes, hasta ${PUBLISH_LIMITS.premium} propiedades) y ` +
      `Holding (${money(PLAN_PRICES.holding)}/mes, para inmobiliarias: publicaciones ilimitadas, panel de empresa y hasta ${HOLDING_TEAM_LIMIT} agentes). ` +
      'Sin cuenta (visitante) solo puedes mirar. Puedes cambiar de plan desde tu Perfil.',
  },
  {
    id: 'puntos',
    keywords: ['puntos', 'punto', 'recompensa', 'recompensas', 'canjear', 'canje', 'premios', 'gamificacion'],
    answer: () => `Ganas puntos usando la app: +${POINTS.contactOwner} al contactar a un propietario por primera vez y +${POINTS.publishProperty} ` +
      'al publicar una propiedad. Los canjeas en tu Perfil por beneficios (descuentos en mudanzas, destacar anuncios…).',
  },
  {
    id: 'publicar',
    keywords: ['publicar', 'publico', 'anunciar', 'anuncio', 'poner en venta', 'poner en alquiler', 'vender mi', 'alquilar mi', 'subir mi', 'mi propiedad'],
    answer: () => 'Para publicar, entra a la pestaña "Publicar": pon título, zona, tipo (venta o alquiler), precio y fotos. ' +
      `Free permite ${PUBLISH_LIMITS.free} propiedades y Premium ${PUBLISH_LIMITS.premium}. Tus publicaciones aparecen en tu Perfil, ` +
      'desde donde también puedes ponerlas en subasta inversa.',
  },
  {
    id: 'mapa',
    keywords: ['mapa', 'ubicacion', 'ubicado', 'localizacion', 'metro', 'cerca', 'cercano', 'cercanos', 'donde queda', 'escuelas', 'supermercado'],
    answer: () => 'En la pestaña "Mapa 3D" ves todas las propiedades sobre el mapa de Ciudad de Panamá: acerca y aleja con la rueda o los botones +/−, ' +
      'arrastra para moverte y toca un punto para ver la propiedad. Puedes activar capas de metro, buses, escuelas, supermercados, malls y más, ' +
      'y filtrar por tipo, habitaciones y precio.',
  },
  {
    id: 'inversion',
    keywords: ['roi', 'inversion', 'invertir', 'rentabilidad', 'rentable', 'plusvalia', 'hipoteca', 'cuota', 'prestamo', 'financiamiento',
      'financiar', 'banco', 'interes', 'ganancia'],
    answer: () => 'En "ROI & Inversión" eliges una propiedad en venta y ves su plusvalía proyectada a 5 años, la cuota de hipoteca ' +
      '(por defecto 20% de inicial a 30 años, tasa de referencia 5.75%) y el retorno si la alquilas. Puedes cambiar la inicial y los años. ' +
      'Las zonas con mejor plusvalía en el catálogo suelen ser Costa del Este y Obarrio.',
  },
  {
    id: 'comparar',
    keywords: ['comparar', 'comparador', 'comparacion', 'diferencia', 'cual es mejor', 'versus', 'vs'],
    answer: () => 'En "Comparar" eliges hasta 3 propiedades y las ves lado a lado: precio, m², habitaciones, gastos mensuales, cercanía y un gráfico radar.',
  },
  {
    id: 'favoritos',
    keywords: ['favorito', 'favoritos', 'guardar', 'guardadas', 'corazon', 'me gusta'],
    answer: () => 'Toca el ❤️ en cualquier propiedad para guardarla en Favoritos; las encuentras en tu Perfil y se mantienen en todos tus dispositivos.',
  },
  {
    id: 'mensajes',
    keywords: ['mensaje', 'mensajes', 'chat', 'chatear', 'contactar', 'contacto', 'escribir', 'propietario', 'dueño', 'hablar con'],
    answer: () => 'Para hablar con un propietario, abre la propiedad y pulsa "Contactar": se abre un chat en la pestaña Mensajes. ' +
      'Ahí también te llegan los mensajes de interesados en tus propiedades y de posibles roommates.',
  },
  {
    id: 'cuenta',
    keywords: ['registrar', 'registro', 'registrarme', 'cuenta', 'crear cuenta', 'iniciar sesion', 'login', 'contraseña', 'password', 'entrar', 'sesion'],
    answer: () => 'Para crear tu cuenta pulsa "regístrate" arriba, elige un plan (Free es gratis) y pon tu nombre, correo y contraseña. ' +
      'Si ya tienes cuenta, usa "inicia sesión" con tu correo y contraseña.',
  },
  {
    id: 'mascotas',
    keywords: ['mascota', 'mascotas', 'perro', 'perros', 'gato', 'gatos', 'pet friendly', 'pet'],
    answer: () => {
      const n = store.properties.filter((p) => p.pets && !p.soldTo).length;
      return `Hay ${n} propiedades que aceptan mascotas. En Inicio marca el filtro "Mascotas" para verlas; ` +
        'en Roommates también puedes buscar compañeros que acepten o tengan mascota.';
    },
  },
  {
    id: 'ayuda',
    generic: true,
    keywords: ['ayuda', 'ayudame', 'que puedes hacer', 'que haces', 'funciones', 'opciones', 'menu'],
    answer: () => 'Puedo ayudarte con: buscar propiedades ("apartamento en Obarrio por menos de 1500"), precios por zona, ' +
      'roommates, subastas inversas, planes, puntos, publicar, el mapa, hipoteca y ROI, comparar, favoritos y mensajes. ¡Pregúntame lo que quieras!',
  },
  {
    id: 'plataforma',
    generic: true,
    keywords: ['alquilapty', 'plataforma', 'pagina', 'aplicacion', 'app', 'sitio', 'web'],
    answer: () => `AlquilaPTY es una plataforma para alquilar, comprar y vender propiedades en Ciudad de Panamá. Hoy tiene ${store.properties.length} propiedades, ` +
      'además de subastas inversas, búsqueda de roommates, mapa, análisis de inversión y chat con propietarios.',
  },
];

const GREETINGS = ['hola', 'buenas', 'buenos', 'saludos', 'hey', 'que tal', 'holi'];
const THANKS = ['gracias', 'grax', 'thanks', 'genial', 'perfecto', 'excelente'];
const BYES = ['adios', 'chao', 'bye', 'hasta luego', 'nos vemos'];

const hasAny = (tokens, text, words) => scoreKeywords(tokens, text, words) > 0;
const isQuestionAboutMeaning = (text) => /\b(que (es|son|significa|quiere decir)|significado|explica|como funciona)\b/.test(text);

// ---------------------------------------------------------------------------
// Búsqueda de propiedades desde el chat
// ---------------------------------------------------------------------------

function searchReply({ zone, type, tx, maxPrice, bedrooms, cheapest }) {
  let items = store.properties.filter((p) => !p.soldTo
    && (!zone || p.zone === zone)
    && (!type || p.type === type)
    && (!tx || p.txType === tx)
    && (maxPrice === undefined || p.price <= maxPrice)
    && (!bedrooms || p.bedrooms >= bedrooms));
  items = items.sort((a, b) => (cheapest ? a.price - b.price : b.ownerRating - a.ownerRating || a.price - b.price));

  const what = [type ? TYPE_PLURALS[type] : 'propiedades', tx ? `en ${tx.toLowerCase()}` : '', zone ? `en ${zone}` : '',
    bedrooms ? `con ${bedrooms}+ hab.` : '', maxPrice ? `hasta ${money(maxPrice)}` : ''].filter(Boolean).join(' ');

  if (!items.length) {
    return `No encontré ${what} ahora mismo. Prueba subiendo el presupuesto, quitando algún filtro o mirando zonas cercanas.`;
  }
  const top = items.slice(0, 3).map(listLine).join('\n');
  const found = items.length === 1 ? `1 resultado (${what})` : `${items.length} ${what}`;
  return `Encontré ${found}${cheapest ? ' (de la más barata a la más cara)' : ''}:\n${top}` +
    (items.length > 3 ? `\n…y ${items.length - 3} más. Míralas en Inicio con esos filtros.` : '\nÁbrelas desde Inicio o el Mapa para ver fotos y detalles.');
}

// ---------------------------------------------------------------------------
// Respuesta principal
// ---------------------------------------------------------------------------

/**
 * @param {string} message Texto del usuario.
 * @returns {string} Respuesta en texto plano (el frontend NO la interpreta como HTML).
 */
function reply(message) {
  const text = normalize(message);
  const tokens = tokenize(message);
  const total = store.properties.length;

  // 1) Una propiedad concreta por su título
  const mentioned = findMentionedProperty(text);
  if (mentioned) return describeProperty(mentioned);

  // 2) Temas de la app (el de mayor puntaje). "¿Qué significa…?" da prioridad a la explicación.
  // Los temas genéricos (ayuda, la plataforma) solo ganan si no hay uno concreto
  const ranked = TOPICS
    .map((t) => ({ topic: t, score: scoreKeywords(tokens, text, t.keywords) - (t.generic ? 0.5 : 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  // 3) Búsqueda de propiedades / precios por zona
  const zone = findZone(tokens, text);
  const maxPrice = findMaxPrice(text);
  const bedrooms = findBedrooms(text);
  const type = findType(tokens, { bedrooms });
  const tx = findTx(tokens);
  const cheapest = hasAny(tokens, text, ['barato', 'barata', 'baratos', 'economico', 'economica', 'mas bajo', 'menor precio']);
  const filters = [zone, type, tx, maxPrice, bedrooms].filter((v) => v !== undefined).length;

  // Un tema gana si se pregunta "qué es…" o si la búsqueda es vaga
  // ("quiero publicar mi apartamento" → cómo publicar, no una lista de apartamentos)
  if (ranked.length && (isQuestionAboutMeaning(text) || filters < 2 || ranked[0].score >= 2)) {
    return ranked[0].topic.answer();
  }

  if (filters >= 2 || type || maxPrice || bedrooms || cheapest) {
    return searchReply({ zone, type, tx, maxPrice, bedrooms, cheapest });
  }
  if (zone) return zoneSummary(zone);
  if (tx) return searchReply({ tx, cheapest });

  // 4) Cortesía
  if (hasAny(tokens, text, THANKS)) return '¡Con gusto! Si necesitas algo más sobre propiedades, roommates o subastas, aquí estoy. 😊';
  if (hasAny(tokens, text, BYES)) return '¡Hasta pronto! Que encuentres tu lugar ideal en Panamá. 🏠';
  if (hasAny(tokens, text, GREETINGS)) {
    return `¡Hola! Soy el asistente de AlquilaPTY. Tenemos ${total} propiedades en Ciudad de Panamá. ` +
      'Pregúntame por ejemplo: "apartamento en alquiler en Obarrio", "¿qué es un roommate?", "¿cómo funcionan las subastas?" o "¿cuánto cuesta Premium?".';
  }

  // 5) No entendí: sugerencias en vez de una respuesta genérica
  return `No estoy seguro de haber entendido "${message.trim().slice(0, 80)}". ` +
    `Puedo ayudarte a buscar entre las ${total} propiedades (por zona, tipo, precio o habitaciones) o explicarte roommates, subastas, planes, ` +
    'puntos, publicar, el mapa, hipoteca/ROI, comparar y mensajes. ¿Puedes decírmelo de otra forma?';
}

module.exports = { reply, normalize, similar, editDistance };
