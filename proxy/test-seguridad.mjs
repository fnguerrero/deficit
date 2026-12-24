/* Regresiones de la auditoría previa a publicar. Sin Cloudflare y sin red:
   node proxy/test-seguridad.mjs */

import worker from './worker.js';
import { limitesDe } from './limites.js';
import { cuotasEnMemoria } from './cuotas-falsas.mjs';

let fallos = 0;
const PENDIENTES = [];
const test = (nombre, fn) => PENDIENTES.push({ nombre, fn });

function esperar(real, esperado, msg) {
  if (JSON.stringify(real) !== JSON.stringify(esperado)) {
    throw new Error(`${msg || ''} esperaba ${JSON.stringify(esperado)}, dio ${JSON.stringify(real)}`);
  }
}

const ORIGEN = 'https://fnguerrero.github.io';
const CUERPO = { model: 'claude-sonnet-5', max_tokens: 1000, messages: [] };

const entorno = (extra = {}) => ({
  ANTHROPIC_API_KEY: 'sk-ant-secreta',
  SUPABASE_URL: 'https://proyecto.supabase.co',
  SUPABASE_ANON: 'sb_publishable_x',
  EMAILS_PERMITIDOS: 'una@ejemplo.com, dos@ejemplo.com',
  CUOTAS: cuotasEnMemoria(),
  ...extra
});

/* El token es el mail: cada test usa el suyo para no depender de la memoria de
   sesiones que el Worker comparte entre pedidos. */
function pedido(token = 'una@ejemplo.com', cuerpo = CUERPO) {
  return new Request('https://proxy.dev/', {
    method: 'POST',
    headers: { Origin: ORIGEN, Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo)
  });
}

/** Supabase dice que el token es el mail; la API contesta 200. */
function espiarFetch() {
  const visto = { api: [] };
  globalThis.fetch = async (url, opts) => {
    if (String(url).endsWith('/auth/v1/user')) {
      return Response.json({ id: 'u', email: opts.headers.Authorization.replace('Bearer ', '') });
    }
    visto.api.push(JSON.parse(opts.body));
    return Response.json({ ok: true });
  };
  return visto;
}

/* ---------------- DEF-04: quién pasa ---------------- */

test('sin EMAILS_PERMITIDOS no pasa nadie', async () => {
  const visto = espiarFetch();
  for (const lista of [undefined, '', ' , ']) {
    const res = await worker.fetch(pedido(), entorno({ EMAILS_PERMITIDOS: lista }));
    esperar(res.status, 403, JSON.stringify(lista));
  }
  esperar(visto.api.length, 0);
});

test('abrirlo a todos hay que pedirlo con *', async () => {
  espiarFetch();
  const res = await worker.fetch(pedido('cualquiera@ejemplo.com'), entorno({ EMAILS_PERMITIDOS: '*' }));
  esperar(res.status, 200);
});

/* ---------------- DEF-04: cuánto ---------------- */

test('el tope del día corta con 429 y no llega a la API', async () => {
  const visto = espiarFetch();
  const env = entorno({ CUOTA_DIARIA: '2' });
  esperar((await worker.fetch(pedido(), env)).status, 200);
  esperar((await worker.fetch(pedido(), env)).status, 200);

  const res = await worker.fetch(pedido(), env);
  esperar(res.status, 429);
  const { error } = await res.json();
  esperar(error.type, 'cuota_agotada');
  esperar(/tope de análisis de hoy \(2\)/.test(error.message), true, error.message);
  esperar(visto.api.length, 2);
});

test('el tope es de cada cuenta, no de todas juntas', async () => {
  espiarFetch();
  const env = entorno({ CUOTA_DIARIA: '1' });
  esperar((await worker.fetch(pedido('una@ejemplo.com'), env)).status, 200);
  esperar((await worker.fetch(pedido('una@ejemplo.com'), env)).status, 429);
  esperar((await worker.fetch(pedido('dos@ejemplo.com'), env)).status, 200);
});

test('el tope del mes corta aunque quede día', async () => {
  espiarFetch();
  const env = entorno({ CUOTA_DIARIA: '50', CUOTA_MENSUAL: '1' });
  esperar((await worker.fetch(pedido(), env)).status, 200);
  const res = await worker.fetch(pedido(), env);
  esperar(res.status, 429);
  esperar(/del mes/.test((await res.json()).error.message), true);
});

test('Opus tiene un tope propio y Sonnet sigue andando', async () => {
  espiarFetch();
  const env = entorno({ CUOTA_OPUS_DIARIA: '1' });
  const opus = { ...CUERPO, model: 'claude-opus-5' };
  esperar((await worker.fetch(pedido('una@ejemplo.com', opus), env)).status, 200);
  esperar((await worker.fetch(pedido('una@ejemplo.com', opus), env)).status, 429);
  esperar((await worker.fetch(pedido(), env)).status, 200);
});

test('un pedido inválido no descuenta cuota', async () => {
  espiarFetch();
  const env = entorno({ CUOTA_DIARIA: '1' });
  esperar((await worker.fetch(pedido('una@ejemplo.com', { ...CUERPO, model: 'otro' }), env)).status, 400);
  esperar((await worker.fetch(pedido(), env)).status, 200);
});

test('sin contador de uso no se gasta', async () => {
  const visto = espiarFetch();
  esperar((await worker.fetch(pedido(), entorno({ CUOTAS: undefined }))).status, 500);
  const roto = { idFromName: (n) => n, get: () => ({ fetch: async () => { throw new Error('caído'); } }) };
  esperar((await worker.fetch(pedido(), entorno({ CUOTAS: roto }))).status, 503);
  esperar(visto.api.length, 0);
});

test('los topes mal escritos caen en el valor por defecto, no en infinito', () => {
  esperar(limitesDe({ CUOTA_DIARIA: 'mil', CUOTA_MENSUAL: '-1', CUOTA_OPUS_DIARIA: '' }),
    { dia: 60, mes: 900, opusDia: 30 });
  esperar(limitesDe({ CUOTA_DIARIA: '0' }).dia, 0);
});

/* ---------------- DEF-04: qué se le deja pedir ---------------- */

test('lo que la app no manda no llega a la API', async () => {
  const visto = espiarFetch();
  await worker.fetch(pedido('una@ejemplo.com', {
    ...CUERPO,
    stream: true,
    tools: [{ name: 'x' }],
    thinking: { type: 'enabled', budget_tokens: 100000 },
    system: 'otra cosa',
    mcp_servers: [{}],
    output_config: { effort: 'max', format: { type: 'json_schema', schema: { type: 'object' } }, raro: 1 },
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hola', cache_control: {} }], extra: 1 }]
  }), entorno());

  esperar(visto.api[0], {
    model: 'claude-sonnet-5',
    max_tokens: 1000,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hola' }] }],
    stream: true,
    output_config: { format: { type: 'json_schema', schema: { type: 'object' } } }
  });
});

test('un documento o una imagen por URL se rechazan', async () => {
  const visto = espiarFetch();
  for (const bloque of [
    { type: 'document', source: { type: 'base64', data: 'x' } },
    { type: 'image', source: { type: 'url', url: 'https://ejemplo.com/a.jpg' } }
  ]) {
    const res = await worker.fetch(
      pedido('una@ejemplo.com', { ...CUERPO, messages: [{ role: 'user', content: [bloque] }] }), entorno());
    esperar(res.status, 400);
  }
  esperar(visto.api.length, 0);
});

/* ---------------- corredor ---------------- */

console.log('\nProxy — seguridad\n');
for (const { nombre, fn } of PENDIENTES) {
  try {
    await fn();
    console.log('  ok  ' + nombre);
  } catch (e) {
    fallos++;
    console.log('  MAL ' + nombre + ' → ' + e.message);
  }
}
console.log(`\n${PENDIENTES.length} tests, ${fallos ? fallos + ' fallando' : 'todo en verde'}\n`);
if (fallos) process.exitCode = 1;
