-- Id del conductor y del cliente en los viajes, y del conductor en las planillas, además del nombre.
-- Con el id, la planilla encuentra los viajes del conductor aunque su nombre se haya escrito o
-- cambiado distinto. Columnas nuevas con valor por defecto: no modifica ni borra datos existentes.

-- AlterTable
ALTER TABLE "planillas" ADD COLUMN     "conductorId" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "viajes" ADD COLUMN     "clienteId" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "conductorId" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "viajes_sedeId_conductorId_idx" ON "viajes"("sedeId", "conductorId");

-- Relleno de los registros existentes: se enlaza por nombre (sin distinguir mayúsculas ni espacios
-- de más) y SOLO cuando el nombre corresponde a un único conductor o cliente de la misma sede. Si
-- hay dos con el mismo nombre, o es un conductor externo, el id queda vacío y se sigue usando el nombre.

UPDATE "viajes" AS v
SET "conductorId" = c."id"
FROM "conductores" AS c
WHERE c."sedeId" = v."sedeId"
  AND upper(regexp_replace(btrim(c."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(v."conductor"), '\s+', ' ', 'g'))
  AND btrim(v."conductor") <> ''
  AND (
    SELECT count(*) FROM "conductores" AS c2
    WHERE c2."sedeId" = v."sedeId"
      AND upper(regexp_replace(btrim(c2."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(v."conductor"), '\s+', ' ', 'g'))
  ) = 1;

UPDATE "viajes" AS v
SET "clienteId" = cl."id"
FROM "clientes" AS cl
WHERE cl."sedeId" = v."sedeId"
  AND upper(regexp_replace(btrim(cl."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(v."cliente"), '\s+', ' ', 'g'))
  AND btrim(v."cliente") <> ''
  AND (
    SELECT count(*) FROM "clientes" AS cl2
    WHERE cl2."sedeId" = v."sedeId"
      AND upper(regexp_replace(btrim(cl2."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(v."cliente"), '\s+', ' ', 'g'))
  ) = 1;

UPDATE "planillas" AS p
SET "conductorId" = c."id"
FROM "conductores" AS c
WHERE c."sedeId" = p."sedeId"
  AND upper(regexp_replace(btrim(c."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(p."conductor"), '\s+', ' ', 'g'))
  AND btrim(p."conductor") <> ''
  AND (
    SELECT count(*) FROM "conductores" AS c2
    WHERE c2."sedeId" = p."sedeId"
      AND upper(regexp_replace(btrim(c2."nombre"), '\s+', ' ', 'g')) = upper(regexp_replace(btrim(p."conductor"), '\s+', ' ', 'g'))
  ) = 1;
