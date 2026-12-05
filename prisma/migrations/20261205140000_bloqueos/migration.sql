-- Bloqueos cortos entre instancias del backend (p. ej. no enviar dos veces el mismo comprobante a
-- SUNAT aunque haya más de una instancia). Tabla nueva: no modifica ninguna existente.

-- CreateTable
CREATE TABLE "bloqueos" (
    "clave" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "hasta" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bloqueos_pkey" PRIMARY KEY ("clave")
);
