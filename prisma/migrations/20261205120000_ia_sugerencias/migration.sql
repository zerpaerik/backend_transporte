-- Lecturas de documentos con IA (piloto): qué propuso la IA y qué guardó la persona, para medir
-- cuántos campos se corrigen. Tabla nueva: no modifica ninguna existente.

-- CreateTable
CREATE TABLE "ia_sugerencias" (
    "id" TEXT NOT NULL,
    "sedeId" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "entidadId" TEXT NOT NULL DEFAULT '',
    "proveedor" TEXT NOT NULL,
    "modelo" TEXT NOT NULL,
    "propuesta" JSONB NOT NULL,
    "aplicados" JSONB,
    "final" JSONB,
    "camposAplicados" INTEGER NOT NULL DEFAULT 0,
    "camposCorregidos" INTEGER,
    "estado" TEXT NOT NULL DEFAULT 'propuesta',
    "duracionMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resueltaEn" TIMESTAMP(3),

    CONSTRAINT "ia_sugerencias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ia_sugerencias_sedeId_createdAt_idx" ON "ia_sugerencias"("sedeId", "createdAt");
