/**
 * Proveedor de IA para leer documentos o textos. Todo el sistema habla con la IA a través de
 * ProveedorIa: para cambiar de proveedor se escribe otra clase con la misma interfaz, sin tocar
 * pantallas ni reglas. Esta implementación usa la API Interactions de Gemini (REST, sin SDK):
 *   POST https://generativelanguage.googleapis.com/v1beta/interactions
 * con el archivo en base64 y la respuesta restringida a un esquema JSON (response_format).
 *
 * La llave vive solo en el servidor (GEMINI_API_KEY). En el nivel gratuito Google puede usar los
 * datos enviados para mejorar sus productos; en el nivel de pago, no (mismo código, otra facturación).
 */

export interface PedidoLectura {
  instrucciones: string; // qué leer y cómo (va como instrucción del sistema)
  esquema: Record<string, unknown>; // JSON Schema de la respuesta
  archivo?: { mime: string; base64: string }; // documento a leer
  texto?: string; // o un texto a leer (p. ej. el mensaje de un rechazo de SUNAT); va marcado como dato
}

export interface ResultadoLectura {
  datos: Record<string, unknown>;
  modelo: string;
}

export interface ProveedorIa {
  readonly nombre: string;
  readonly modelo: string;
  leer(pedido: PedidoLectura): Promise<ResultadoLectura>;
}

export type MotivoErrorIa = 'cuota' | 'credenciales' | 'rechazo' | 'servicio' | 'respuesta';

/** Error del proveedor ya clasificado, para responder al usuario con un mensaje claro. */
export class ErrorIa extends Error {
  constructor(message: string, readonly motivo: MotivoErrorIa, readonly status = 0) {
    super(message);
  }
}

const URL_INTERACTIONS = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// Revisión de la API con la que se escribió esta integración (fija el comportamiento ante cambios).
const API_REVISION = '2026-05-20';
export const MODELO_GEMINI_POR_DEFECTO = 'gemini-4-hydrogen';

export class GeminiProveedor implements ProveedorIa {
  readonly nombre = 'gemini';

  constructor(
    private readonly apiKey: string,
    readonly modelo: string = MODELO_GEMINI_POR_DEFECTO,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 45_000,
  ) {}

  async leer({ instrucciones, esquema, archivo, texto: datos }: PedidoLectura): Promise<ResultadoLectura> {
    if (!archivo && !datos) throw new ErrorIa('No hay nada que leer.', 'rechazo');
    const cuerpo = {
      model: this.modelo,
      store: false, // que Google no guarde la conversación
      system_instruction: instrucciones,
      input: [
        archivo
          ? { type: 'text', text: 'Lee el documento adjunto y devuelve los campos del esquema.' }
          : { type: 'text', text: `Lee los datos entre <datos> y </datos> y devuelve los campos del esquema.\n<datos>\n${datos}\n</datos>` },
        ...(archivo ? [{ type: archivo.mime === 'application/pdf' ? 'document' : 'image', mime_type: archivo.mime, data: archivo.base64 }] : []),
      ],
      response_format: { type: 'text', mime_type: 'application/json', schema: esquema },
      generation_config: { thinking_level: 'low', max_output_tokens: 4096 },
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(URL_INTERACTIONS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey, 'Api-Revision': API_REVISION },
        body: JSON.stringify(cuerpo),
        signal: ctrl.signal,
      });
    } catch (e: any) {
      const msg = e?.name === 'AbortError' ? 'Gemini no respondió a tiempo.' : `No se pudo contactar a Gemini: ${e?.message || 'error de red'}`;
      throw new ErrorIa(msg, 'servicio');
    } finally {
      clearTimeout(timer);
    }

    const texto = await res.text();
    if (!res.ok) throw errorHttp(res.status, texto);

    let interaccion: any;
    try { interaccion = JSON.parse(texto); } catch { throw new ErrorIa('Gemini devolvió una respuesta que no es JSON.', 'respuesta', res.status); }
    if (interaccion?.status !== 'completed') {
      throw new ErrorIa(`Gemini no completó la lectura (estado "${interaccion?.status ?? 'desconocido'}").`, 'respuesta', res.status);
    }
    const salida = textoDeSalida(interaccion);
    if (!salida) throw new ErrorIa('Gemini no devolvió texto.', 'respuesta', res.status);
    try {
      const datos = JSON.parse(salida);
      if (!datos || typeof datos !== 'object' || Array.isArray(datos)) throw new Error();
      return { datos, modelo: String(interaccion.model || this.modelo) };
    } catch {
      throw new ErrorIa('Gemini devolvió un JSON inválido.', 'respuesta', res.status);
    }
  }
}

// El texto final está en el último paso "model_output": steps[].content[] con type "text".
export function textoDeSalida(interaccion: any): string {
  const pasos: any[] = Array.isArray(interaccion?.steps) ? interaccion.steps : [];
  const salida = [...pasos].reverse().find((p) => p?.type === 'model_output');
  const partes: any[] = Array.isArray(salida?.content) ? salida.content : [];
  return partes.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('').trim();
}

function errorHttp(status: number, texto: string): ErrorIa {
  let detalle = '';
  try {
    const j = JSON.parse(texto);
    detalle = String(j?.error?.message || j?.error?.status || j?.message || '');
  } catch { detalle = texto; }
  detalle = detalle.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (status === 429) return new ErrorIa(`Se agotó la cuota de Gemini por ahora. ${detalle}`.trim(), 'cuota', status);
  if (status === 401 || status === 403) return new ErrorIa(`Gemini rechazó la llave (GEMINI_API_KEY). ${detalle}`.trim(), 'credenciales', status);
  if (status >= 400 && status < 500) return new ErrorIa(`Gemini no aceptó el documento (HTTP ${status}). ${detalle}`.trim(), 'rechazo', status);
  return new ErrorIa(`Gemini no está disponible (HTTP ${status}). ${detalle}`.trim(), 'servicio', status);
}

/** Proveedor configurado en el servidor, o null si la IA está apagada (falta configuración). */
export function crearProveedorIa(env: NodeJS.ProcessEnv = process.env): ProveedorIa | null {
  const proveedor = (env.IA_PROVEEDOR || '').trim().toLowerCase();
  if (proveedor === 'gemini' && env.GEMINI_API_KEY?.trim()) {
    return new GeminiProveedor(env.GEMINI_API_KEY.trim(), env.IA_MODELO?.trim() || MODELO_GEMINI_POR_DEFECTO);
  }
  return null;
}
