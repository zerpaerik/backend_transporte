import { PartialType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsDateString, IsIn, IsNumber, IsOptional, IsString, IsNotEmpty, Min, ValidateNested } from 'class-validator';

// Datos que reciben las rutas de facturas (validados por ValidationPipe).

export class ItemDto {
  @IsString() @IsNotEmpty() descripcion: string;
  @IsNumber() @Min(0) @IsOptional() cantidad?: number;
  @IsNumber() @Min(0) valorUnitario: number;
  @IsString() @IsOptional() afectacion?: string;
  @IsString() @IsOptional() unidad?: string;
}

// Un servicio (viaje) del comprobante con su propio valor referencial.
export class ServicioVRDto {
  @IsString() @IsOptional() detalle?: string;
  @IsNumber() @Min(0) valor: number;
  @IsIn(['', 'local', 'nacional']) @IsOptional() ambito?: string;
  @IsString() @IsOptional() ruta?: string;
  @IsString() @IsOptional() destino?: string;
  @IsString() @IsOptional() puerto?: string;
  @IsString() @IsOptional() zona?: string;
  @IsString() @IsOptional() tipoCarga?: string;
  @IsNumber() @Min(0) @IsOptional() pesoTM?: number;
}

export class CreateFacturaDto {
  @IsString() @IsOptional() serie?: string;
  @IsIn(['Factura', 'Boleta', 'N. Crédito', 'N. Débito']) tipo: string;
  @IsString() @IsOptional() tipoDocCodigo?: string;
  @IsString() @IsNotEmpty() cliente: string;
  @IsString() @IsOptional() ruc?: string;
  @IsString() @IsOptional() direccion?: string;
  @IsDateString() fecha: string;
  @IsString() @IsOptional() viaje?: string;
  @IsNumber() @Min(0) @IsOptional() monto?: number;
  @IsNumber() @Min(0) @IsOptional() igv?: number;
  @IsIn(['Emitida', 'Aceptada', 'Pagada', 'Anulada']) @IsOptional() estadoSunat?: string;
  // Electrónica
  @IsArray() @ValidateNested({ each: true }) @Type(() => ItemDto) @IsOptional() items?: ItemDto[];
  @IsString() @IsOptional() moneda?: string;
  @IsNumber() @Min(0) @IsOptional() tipoCambio?: number;
  @IsNumber() @IsOptional() valorReferencial?: number;
  // Desglose del valor referencial por servicio (un viaje = una fila). Si viene,
  // manda sobre los insumos sueltos de abajo: el total es la suma de los servicios.
  @IsArray() @ValidateNested({ each: true }) @Type(() => ServicioVRDto) @IsOptional() serviciosVR?: ServicioVRDto[];
  // Insumos del valor referencial (tablas DS 022-2025-MTC)
  @IsIn(['', 'local', 'nacional']) @IsOptional() vrAmbito?: string;
  @IsString() @IsOptional() vrRuta?: string;
  @IsString() @IsOptional() vrDestino?: string;
  @IsString() @IsOptional() vrPuerto?: string;
  @IsString() @IsOptional() vrZona?: string;
  @IsString() @IsOptional() vrTipoCarga?: string;
  @IsNumber() @Min(0) @IsOptional() pesoTM?: number;
  @IsString() @IsOptional() referenciaVR?: string;
  @IsString() @IsOptional() guia?: string;
  @IsString() @IsOptional() guiaTransportista?: string;
  // Códigos de los viajes de Operaciones incluidos (OP-0012…): al emitirse se marcan como facturados.
  @IsArray() @IsString({ each: true }) @IsOptional() viajesCodigos?: string[];
  @IsString() @IsOptional() ubigeoOrigen?: string;
  @IsString() @IsOptional() ubigeoDestino?: string;
  @IsString() @IsOptional() origen?: string;
  @IsString() @IsOptional() destino?: string;
  @IsString() @IsOptional() detalleViaje?: string;
  @IsString() @IsOptional() observaciones?: string;
  @IsIn(['Contado', 'Credito']) @IsOptional() formaPago?: string;
  @IsDateString() @IsOptional() fechaVencimiento?: string;
  // Referencia para NC/ND
  @IsString() @IsOptional() docRefTipo?: string;
  @IsString() @IsOptional() docRefSerie?: string;
  @IsString() @IsOptional() docRefCorrelativo?: string;
  @IsString() @IsOptional() codTipNc?: string;
  @IsString() @IsOptional() motivo?: string;
}
export class UpdateFacturaDto extends PartialType(CreateFacturaDto) {}

export class AnularDto { @IsString() @IsOptional() motivo?: string; }
export class CorreoDto { @IsString() @IsNotEmpty() correo: string; }
// Cobranza: marcar pagada / pendiente y adjuntar comprobantes de pago.
export class PagoDto {
  @IsBoolean() pagada: boolean;
  @IsDateString() @IsOptional() fechaPago?: string;
  @IsString() @IsOptional() notaPago?: string;
  @IsNumber() @Min(0) @IsOptional() montoCobrado?: number; // en la moneda del comprobante; por defecto, el neto
  @IsIn(['Cliente', 'Empresa']) @IsOptional() detraccionResponsable?: string; // si no viene, se deduce del monto cobrado
}
// Pago recibido (completo o a cuenta). cerrar = con este pago la factura queda cancelada.
export class AbonoDto {
  @IsDateString() fecha: string;
  @IsNumber() @Min(0.01) monto: number; // en la moneda del comprobante
  @IsString() @IsOptional() nota?: string;
  @IsBoolean() @IsOptional() cerrar?: boolean;
  @IsIn(['Cliente', 'Empresa']) @IsOptional() detraccionResponsable?: string; // si no viene, se deduce de lo cobrado
}
// Depósito de la detracción en el Banco de la Nación. numero vacío = quitar el depósito.
export class DetraccionDto {
  @IsIn(['Cliente', 'Empresa']) @IsOptional() responsable?: string;
  @IsDateString() @IsOptional() fecha?: string | null;
  @IsString() @IsOptional() numero?: string;
  @IsNumber() @Min(0) @IsOptional() monto?: number; // soles
}

// Archivos adjuntos de la factura: constancias de pago o documentos que pide el cliente para
// pagar (guías firmadas, conformidad del servicio…). Los documentos aceptan también Word y Excel.
export const MIME_PAGO = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MIME_DOCUMENTO = [
  ...MIME_PAGO,
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
export class ComprobantePagoDto {
  @IsString() @IsNotEmpty() base64: string;
  @IsString() @IsOptional() nombre?: string;
  @IsIn(MIME_DOCUMENTO, { message: 'Formato no permitido: usa JPG, PNG, PDF, Word o Excel.' }) mime: string;
  @IsIn(['pago', 'documento']) @IsOptional() tipo?: string;
}
