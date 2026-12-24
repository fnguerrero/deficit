/* ============================================================
   tests3.js — regresiones de la auditoría previa a publicar.

   Va aparte porque tests.js y tests2.js ya rozan su límite. El corredor y las
   ayudas (test, esperar, comidaLocal, LLAVE) siguen viviendo en tests.js.
   ============================================================ */

const PROPIOS = [];
const prueba = (nombre, fn) => PROPIOS.push({ nombre, fn });

/* ---------------- DEF-06: la bajada paginada ---------------- */

/** Como PostgREST: nunca devuelve más de `tope` filas, pida lo que pida. */
function servidorConTope(comidas = [], tope = 1000) {
  const tablas = { comidas: [...comidas], dias: [], perfil: [] };
  const pedidos = [];

  const fetchFn = async (url, opciones = {}) => {
    const ruta = url.split('/rest/v1/')[1];
    const tabla = ruta.split('?')[0];
    pedidos.push({ ruta, metodo: opciones.method || 'GET' });

    if ((opciones.method || 'GET') === 'POST') {
      return { ok: true, status: 204, json: async () => [] };
    }

    const q = new URLSearchParams(ruta.split('?')[1]);
    const desde = Number((q.get('subido') || 'gt.0').replace('gt.', ''));
    const limite = Math.min(Number(q.get('limit')) || tope, tope);
    const salto = Number(q.get('offset')) || 0;

    const filas = tablas[tabla]
      .filter(f => Number(f.subido) > desde)
      .sort((a, b) => a.subido - b.subido || String(a.id).localeCompare(String(b.id)))
      .slice(salto, salto + limite);

    return { ok: true, status: 200, json: async () => clonar(filas) };
  };

  const cliente = clienteSupabase({ url: 'https://xxx.supabase.co', anonKey: 'anon-de-prueba', fetchFn });
  return { cliente, tablas, pedidos };
}

const filaSubida = (id, subido) =>
  comidaAFila(comidaLocal(id, { act: 1000 }), '2026-08-20', LLAVE, subido);

const comidasDe = (estado) => Object.values(estado.dias).flatMap(d => d.comidas.map(c => c.id));

prueba('DEF-06: un dispositivo nuevo baja las 2.500 comidas, no solo las primeras mil', async () => {
  const filas = Array.from({ length: 2500 }, (_, i) => filaSubida('c' + String(i).padStart(4, '0'), 1000 + i));
  const s = servidorConTope(filas);

  const r = await sincronizar({ cliente: s.cliente, estado: migrar(null), llave: LLAVE, ahora: 1e9 });

  esperar(comidasDe(r.estado).length, 2500);
  esperar(r.resumen.nuevas, 2500);
});

prueba('DEF-06: las páginas se piden con un orden sin empates', async () => {
  const s = servidorConTope();
  await s.cliente.traer('comidas', LLAVE, 0);
  await s.cliente.traer('dias', LLAVE, 0);

  esperarQue(s.pedidos[0].ruta.includes('order=subido.asc,llave.asc,id.asc&limit=500&offset=0'), s.pedidos[0].ruta);
  esperarQue(s.pedidos[1].ruta.includes('order=subido.asc,llave.asc,fecha.asc'), s.pedidos[1].ruta);
});

prueba('DEF-06: se sigue bajando desde lo último leído, no desde la hora de este aparato', async () => {
  const s = servidorConTope([filaSubida('primera', 5000000)]);

  // el reloj de este dispositivo va muy adelantado respecto del servidor
  const uno = await sincronizar({ cliente: s.cliente, estado: migrar(null), llave: LLAVE, ahora: 90000000 });
  esperar(uno.cursor, 5000000);

  s.tablas.comidas.push(filaSubida('segunda', 6000000));
  const dos = await sincronizar({
    cliente: s.cliente, estado: uno.estado, llave: LLAVE,
    ultimoSync: uno.ultimoSync, cursor: uno.cursor, ahora: 90001000
  });

  esperar(comidasDe(dos.estado).sort(), ['primera', 'segunda']);
});

prueba('DEF-06: una fila con la hora en el futuro no adelanta el cursor', async () => {
  const s = servidorConTope([filaSubida('futura', 9e12)]);
  const r = await sincronizar({ cliente: s.cliente, estado: migrar(null), llave: LLAVE, ahora: 1000000 });
  esperar(r.cursor, 1000000);
});

prueba('DEF-06: con la cuenta o la llave recién cambiada se baja todo aunque quede un cursor', async () => {
  const s = servidorConTope([filaSubida('vieja', 500)]);
  const r = await sincronizar({
    cliente: s.cliente, estado: migrar(null), llave: LLAVE, ultimoSync: 0, cursor: 9e12, ahora: 1e9
  });
  esperar(comidasDe(r.estado), ['vieja']);
});

prueba('DEF-06: una respuesta ilegible corta el sync en vez de darlo por leído', async () => {
  const cliente = clienteSupabase({
    url: 'https://xxx.supabase.co', anonKey: 'anon-de-prueba',
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ raro: true }) })
  });
  let mensaje = '';
  try { await cliente.traer('comidas', LLAVE, 0); } catch (e) { mensaje = e.message; }
  esperarQue(/no se pudo leer/.test(mensaje), mensaje);
});

/* ---------------- DEF-05: el alta ---------------- */

prueba('DEF-05: las cuentas nuevas piden 10 caracteres y el mensaje repite lo que diga el servidor', () => {
  esperar(CLAVE_MINIMA, 10);
  esperarQue(/al menos 12 /.test(mensajeDeAuth(422, { msg: 'Password should be at least 12 characters' })));
});

/* ---------------- corredor ---------------- */

const anterior = window.__listo;
window.__listo = (async () => {
  await anterior;
  for (const { nombre, fn } of PROPIOS) {
    try {
      await fn();
      R.detalle.push({ ok: true, nombre });
    } catch (e) {
      R.fallos++;
      R.detalle.push({ ok: false, nombre, error: e.message });
    }
    R.total++;
  }
  pintar();
  return { total: R.total, fallos: R.fallos };
})();
