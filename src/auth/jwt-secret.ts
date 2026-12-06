// Secreto con el que se firman y verifican los tokens de sesión. Es obligatorio: con un valor
// conocido (el antiguo "dev-secret" o el de ejemplo de .env.example) cualquiera podría fabricar un
// token válido. Si falta o es uno de esos, el backend no arranca y lo dice en el log.
const VALORES_INSEGUROS = new Set(['dev-secret', 'cambia-esto-por-un-secreto-largo-y-aleatorio']);

export function jwtSecret(): string {
  const secreto = process.env.JWT_SECRET;
  if (!secreto || !secreto.trim()) {
    throw new Error('Falta la variable de entorno JWT_SECRET: configúrala con un valor largo y aleatorio antes de arrancar.');
  }
  if (VALORES_INSEGUROS.has(secreto.trim())) {
    throw new Error('JWT_SECRET tiene un valor de ejemplo conocido: reemplázalo por uno largo y aleatorio antes de arrancar.');
  }
  return secreto;
}
