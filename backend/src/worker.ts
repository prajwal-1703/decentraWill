import './tracing';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { JsonLogger } from './common/observability';
import { WorkerService } from './jobs/worker.service';

/** Standalone worker process: no HTTP server, horizontally scalable. */
async function main() {
  const logger = new JsonLogger();
  const app = await NestFactory.createApplicationContext(AppModule, { logger });
  app.enableShutdownHooks();
  await app.get(WorkerService).start();
  new Logger('Worker').log('DecentraWill worker is running');
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal worker startup error:', err.message);
  process.exit(1);
});
