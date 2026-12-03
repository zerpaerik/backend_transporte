-- Empresa (sede) que cubre cada servicio agendado. La agenda es compartida entre las empresas.
ALTER TABLE "agenda" ADD COLUMN IF NOT EXISTS "empresa" TEXT NOT NULL DEFAULT '';
