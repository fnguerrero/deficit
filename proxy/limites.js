/* ============================================================
   limites.js — cuánto puede gastar cada cuenta y qué se le deja pedir.

   El freno por IP no es un tope de gasto: con otra IP se empieza de nuevo y no
   hay día ni mes. Acá se cuenta por cuenta, del lado del servidor, que es el
   único lugar donde nadie lo puede borrar.
   ============================================================ */

/* Techo por pedido: el análisis de una comida no necesita más que esto. */
export const MAX_TOKENS = 4096;

/* Valores si no se cargan CUOTA_DIARIA, CUOTA_MENSUAL y CUOTA_OPUS_DIARIA. */
const CUOTA_DEFECTO = { dia: 60, mes: 900, opusDia: 30 };

const entero = (v, defecto) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isInteger(n) && n >= 0 ? n : defecto;
};

export function limitesDe(env) {
  return {
    dia: entero(env.CUOTA_DIARIA, CUOTA_DEFECTO.dia),
    mes: entero(env.CUOTA_MENSUAL, CUOTA_DEFECTO.mes),
    opusDia: entero(env.CUOTA_OPUS_DIARIA, CUOTA_DEFECTO.opusDia)
  };
}

/* El día corta a la medianoche de Argentina (UTC-3, sin horario de verano). */
const diaDe = (ahora) => new Date(ahora - 3 * 3600 * 1000).toISOString().slice(0, 10);

/**
 * El contador. Es un Durable Object, uno por cuenta: los pedidos de la misma
 * cuenta pasan de a uno, así que "leer, comparar y sumar" no tiene carreras.
 */
export class Cuota {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const { limites, opus, ahora } = await request.json();
    const hoy = diaDe(ahora);
    const mes = hoy.slice(0, 7);

    const u = (await this.state.storage.get('uso')) || {};
    const uso = {
      dia: hoy,
      mes,
      delDia: u.dia === hoy ? u.delDia : 0,
      opus: u.dia === hoy ? u.opus : 0,
      delMes: u.mes === mes ? u.delMes : 0
    };

    const no = (mensaje) => Response.json({ ok: false, status: 429, mensaje });
    if (uso.delMes >= limites.mes) {
      return no(`Llegaste al tope de análisis del mes (${limites.mes}). Se renueva el mes que viene.`);
    }
    if (uso.delDia >= limites.dia) {
      return no(`Llegaste al tope de análisis de hoy (${limites.dia}). Mañana se renueva.`);
    }
    if (opus && uso.opus >= limites.opusDia) {
      return no(`Llegaste al tope de hoy con Opus (${limites.opusDia}). Cambiá a Sonnet en Ajustes.`);
    }

    uso.delDia++;
    uso.delMes++;
    if (opus) uso.opus++;
    await this.state.storage.put('uso', uso);
    return Response.json({ ok: true });
  }
}

/**
 * Anota un análisis a nombre de la cuenta. Si no se puede contar, no se deja
 * pasar: sin contador no hay techo de gasto.
 */
export async function gastarCuota(env, quien, modelo) {
  if (!env.CUOTAS) return { ok: false, status: 500, mensaje: 'El proxy no tiene el contador de uso configurado.' };
  try {
    const cuota = env.CUOTAS.get(env.CUOTAS.idFromName(quien));
    const res = await cuota.fetch('https://cuota/', {
      method: 'POST',
      body: JSON.stringify({ limites: limitesDe(env), opus: /opus/.test(modelo), ahora: Date.now() })
    });
    return await res.json();
  } catch {
    return { ok: false, status: 503, mensaje: 'No se pudo controlar el uso. Probá de nuevo en un momento.' };
  }
}

const ESFUERZOS = ['low', 'medium', 'high'];

/** Solo texto y fotos en base64: lo que la app manda y nada más. */
function bloqueLimpio(b) {
  if (b?.type === 'text' && typeof b.text === 'string') return { type: 'text', text: b.text };
  if (b?.type === 'image' && b.source?.type === 'base64') {
    return { type: 'image', source: { type: 'base64', media_type: b.source.media_type, data: b.source.data } };
  }
  return null;
}

/**
 * El pedido que de verdad sale hacia la API, armado de nuevo campo por campo.
 *
 * Reenviar el cuerpo tal cual dejaba que cualquiera sumara `tools`, `thinking`
 * o lo que la API estrene mañana, todo pagado con esta clave.
 * Devuelve null si trae algo que la app no usa dentro de los mensajes.
 */
export function pedidoLimpio(cuerpo) {
  if (!Array.isArray(cuerpo.messages) || cuerpo.messages.length > 8) return null;

  const messages = [];
  for (const m of cuerpo.messages) {
    if (m?.role !== 'user' && m?.role !== 'assistant') return null;
    if (typeof m.content === 'string') { messages.push({ role: m.role, content: m.content }); continue; }
    if (!Array.isArray(m.content)) return null;
    const content = m.content.map(bloqueLimpio);
    if (content.includes(null)) return null;
    messages.push({ role: m.role, content });
  }

  const pedido = {
    model: cuerpo.model,
    max_tokens: Math.min(Number(cuerpo.max_tokens) || MAX_TOKENS, MAX_TOKENS),
    messages
  };
  if (cuerpo.stream === true) pedido.stream = true;

  const salida = {};
  const formato = cuerpo.output_config?.format;
  if (formato?.type === 'json_schema') salida.format = { type: 'json_schema', schema: formato.schema };
  if (ESFUERZOS.includes(cuerpo.output_config?.effort)) salida.effort = cuerpo.output_config.effort;
  if (Object.keys(salida).length) pedido.output_config = salida;

  return pedido;
}
