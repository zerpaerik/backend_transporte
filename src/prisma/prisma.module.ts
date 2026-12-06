import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { BloqueosService } from './bloqueos.service';

@Global()
@Module({
  providers: [PrismaService, BloqueosService],
  exports: [PrismaService, BloqueosService],
})
export class PrismaModule {}
