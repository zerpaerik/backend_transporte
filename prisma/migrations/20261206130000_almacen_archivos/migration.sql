-- Archivos en almacenamiento de objetos (Cloudflare R2 u otro compatible con S3).
-- Cada archivo binario gana una columna con la clave de su objeto en el almacenamiento. Mientras el
-- almacenamiento no esté configurado (variables ALMACEN_*) queda en NULL y los bytes siguen en la
-- base como hasta ahora. Solo se agregan columnas opcionales: no cambia ni se pierde ningún dato.
-- Para pasar después los archivos existentes: npm run mover-archivos (ver README).

ALTER TABLE "vehiculos" ADD COLUMN "fotoClave" TEXT;
ALTER TABLE "conductores" ADD COLUMN "fotoClave" TEXT;
ALTER TABLE "documentos_conductor" ADD COLUMN "archivoClave" TEXT;
ALTER TABLE "documentos_vehiculo" ADD COLUMN "archivoClave" TEXT;
ALTER TABLE "archivos" ADD COLUMN "dataClave" TEXT;
ALTER TABLE "cita_archivos" ADD COLUMN "archivoClave" TEXT;
ALTER TABLE "factura_comprobantes_pago" ADD COLUMN "archivoClave" TEXT;
