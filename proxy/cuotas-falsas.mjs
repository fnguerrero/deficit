/* El binding del Durable Object, en memoria, para los tests en Node: usa la
   clase Cuota de verdad y solo le cambia el almacenamiento. */

import { Cuota } from './limites.js';

export function cuotasEnMemoria() {
  const objetos = new Map();

  return {
    idFromName: (nombre) => nombre,
    get(id) {
      if (!objetos.has(id)) {
        const datos = new Map();
        objetos.set(id, new Cuota({
          storage: {
            get: async (k) => datos.get(k),
            put: async (k, v) => { datos.set(k, structuredClone(v)); }
          }
        }));
      }
      const objeto = objetos.get(id);
      return { fetch: (url, opts) => objeto.fetch(new Request(url, opts)) };
    }
  };
}
