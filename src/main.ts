import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { DateSerializerInterceptor } from './common/date-serializer.interceptor';
import { PrismaExceptionFilter } from './common/prisma-exception.filter';
import { aplicarSeguridadHttp } from './common/http-security';

// Zona horaria del backend: Perú (America/Lima). Se puede sobreescribir con la
// variable de entorno TZ. Afecta a new Date(), rangos de fecha y logs.
process.env.TZ = process.env.TZ || 'America/Lima';

async function bootstrap() {
  // El cuerpo de las peticiones lo lee aplicarSeguridadHttp (con límite según la ruta).
  const app = await NestFactory.create(AppModule, { bodyParser: false });

  app.setGlobalPrefix('api');

  app.enableCors({
    origin: process.env.FRONTEND_URL && process.env.FRONTEND_URL !== '*'
      ? process.env.FRONTEND_URL.split(',').map((s) => s.trim())
      : true,
    credentials: true,
  });

  // Después de CORS: así un error de tamaño (413) también lleva los encabezados CORS y el
  // navegador muestra el mensaje en vez de un falso "sin conexión".
  aplicarSeguridadHttp(app);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.useGlobalInterceptors(new DateSerializerInterceptor());
  app.useGlobalFilters(new PrismaExceptionFilter());

  const port = process.env.PORT ? Number(process.env.PORT) : 3001;
  await app.listen(port, '0.0.0.0');
  // eslint-disable-next-line no-console
  console.log(`🚛 Backend de transporte escuchando en http://localhost:${port}/api`);
}
bootstrap();
