import { IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Min } from 'class-validator';
import { URL_MIFACT_FORMATO } from './mifact-config.service';

// Datos que reciben las rutas del emisor y de las tarifas referenciales (validados por ValidationPipe).

export class UpdateEmisorDto {
  @IsString() @IsOptional() ruc?: string;
  @IsString() @IsOptional() razonSocial?: string;
  @IsString() @IsOptional() nombreComercial?: string;
  @IsString() @IsOptional() ubigeo?: string;
  @IsString() @IsOptional() direccionFiscal?: string;
  @IsString() @IsOptional() codAnexo?: string;
  @IsString() @IsOptional() serieFactura?: string;
  @IsString() @IsOptional() serieBoleta?: string;
  @IsString() @IsOptional() serieNotaCredito?: string;
  @IsString() @IsOptional() serieNotaDebito?: string;
  @IsString() @IsOptional() serieGuiaTransportista?: string;
  @IsString() @IsOptional() registroMtc?: string;
  @IsString() @IsOptional() puntoVenta?: string;
  @IsString() @IsOptional() ctaDetraccion?: string;
  @IsNumber() @Min(0) @IsOptional() porcDetraccion?: number;
  @IsString() @IsOptional() codDetraccion?: string;
  @IsNumber() @Min(0) @IsOptional() umbralDetraccion?: number;
  @IsString() @IsOptional() formatoImpresion?: string;
  @IsString() @IsOptional() correoEnvio?: string;
  @IsBoolean() @IsOptional() activo?: boolean;
}

// El token va aparte de los datos del emisor: solo se cambia a propósito y nunca vuelve al navegador.
// Los tokens de MiFact son base64 (letras, números, + / =).
const TOKEN_FORMATO = /^[A-Za-z0-9+/=]{8,200}$/;
export class TokenDto {
  @IsString() @IsNotEmpty() @Matches(TOKEN_FORMATO, { message: 'El token no tiene el formato de MiFact (letras, números, + / =, sin espacios).' }) token: string;
}
// URL de producción del servicio de facturación de MiFact de la empresa (MiFact asigna una por RUC).
export class UrlDto {
  @IsString() @IsNotEmpty() @Matches(URL_MIFACT_FORMATO, { message: 'La URL debe ser la del servicio de MiFact, p. ej. https://mifact.net.pe/mifactapi48/invoiceService.svc/' }) url: string;
}
export class ProbarTokenDto {
  // Si viene, se prueba ESTE token contra todas las empresas (para saber de cuál es).
  // Si no, se prueba el token actual de la sede contra su RUC.
  @IsString() @IsOptional() @Matches(TOKEN_FORMATO, { message: 'El token no tiene el formato de MiFact (letras, números, + / =, sin espacios).' }) token?: string;
}

export class SetCorrelativoDto {
  @IsIn(['01', '03', '07', '08', '31']) tipoDoc: string; // 01 factura · 03 boleta · 07 NC · 08 ND · 31 GRE transportista
  @IsNumber() @Min(1) desde: number; // próximo número a usar
}

// --- Valor referencial de la detracción (tablas del DS 022-2025-MTC) ---
export class ValorRefDto {
  @IsIn(['local', 'nacional']) ambito: string;
  @IsNumber() @Min(0) @IsOptional() pesoTM?: number; // toneladas transportadas
  // nacional
  @IsString() @IsOptional() ruta?: string;
  @IsString() @IsOptional() destino?: string;
  // local (puerto)
  @IsString() @IsOptional() puerto?: string;
  @IsString() @IsOptional() zona?: string;
  @IsString() @IsOptional() tipoCarga?: string;
}
