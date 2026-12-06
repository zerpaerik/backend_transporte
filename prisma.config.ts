// Configuración de la CLI de Prisma (reemplaza la clave "prisma" de package.json, que Prisma 7 elimina).
// Con este archivo la CLI ya no lee .env por su cuenta: en local se carga aquí; en Railway las
// variables vienen del entorno y no hace falta el archivo.
import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'ts-node prisma/seed.ts',
  },
});
