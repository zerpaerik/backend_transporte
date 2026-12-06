import { Type } from 'class-transformer';
import { IsArray, IsDateString, IsIn, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';

// Datos que reciben las rutas de la GRE del transportista (validados por ValidationPipe).

class GreItemDto {
  @IsString() descripcion: string;
  @IsNumber() @Min(0) @IsOptional() cantidad?: number;
  @IsNumber() @Min(0) @IsOptional() peso?: number;
  @IsString() @IsOptional() unidad?: string;
}
export class GuiaInputDto {
  @IsDateString() @IsOptional() fechaTraslado?: string;
  @IsString() @IsOptional() partidaDir?: string;
  @IsString() @IsOptional() partidaUbigeo?: string;
  @IsString() @IsOptional() llegadaDir?: string;
  @IsString() @IsOptional() llegadaUbigeo?: string;
  // Remitente (por defecto el cliente del viaje, pero editable)
  @IsString() @IsOptional() remitenteRuc?: string;
  @IsString() @IsOptional() remitenteRazon?: string;
  @IsString() @IsOptional() destinatarioRuc?: string;
  @IsString() @IsOptional() destinatarioRazon?: string;
  // Conductor y vehículos (precargados del viaje, editables para corregir DNI/licencia/TUC)
  @IsString() @IsOptional() conductorNombre?: string;
  @IsString() @IsOptional() conductorDni?: string;
  @IsString() @IsOptional() conductorLicencia?: string;
  @IsString() @IsOptional() placaTracto?: string;
  @IsString() @IsOptional() tucTracto?: string;
  @IsString() @IsOptional() placaCarreta?: string;
  @IsString() @IsOptional() tucCarreta?: string;
  @IsNumber() @Min(0) @IsOptional() pesoBruto?: number;
  @IsString() @IsOptional() unidad?: string;
  @IsString() @IsOptional() docRefTipo?: string;
  @IsString() @IsOptional() docRefNumero?: string;
  @IsIn(['remitente', 'tercero', 'subcontratado']) @IsOptional() pagadorFlete?: string;
  @IsString() @IsOptional() terceroRuc?: string;
  @IsString() @IsOptional() terceroRazon?: string;
  @IsString() @IsOptional() observaciones?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => GreItemDto) @IsOptional() items?: GreItemDto[];
}
export class AnularGuiaDto { @IsString() @IsOptional() motivo?: string; }
