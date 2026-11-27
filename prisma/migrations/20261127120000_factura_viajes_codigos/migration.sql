-- Códigos de los viajes de Operaciones incluidos en cada comprobante.
ALTER TABLE "facturas" ADD COLUMN IF NOT EXISTS "viajesCodigos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
