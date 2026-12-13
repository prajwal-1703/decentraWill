import './tracing';
import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap';
import { config } from './config/configuration';
import { WorkerService } from './jobs/worker.service';

async function main() {
  const app = await createApp();
  if (config.workersInApi) await app.get(WorkerService).start();
  await app.listen(config.port);
  const logger = new Logger('Bootstrap');
  logger.log(`DecentraWill API listening on :${config.port} (docs at /api/docs, workers in-process: ${config.workersInApi})`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal startup error:', err.message);
  process.exit(1);
});
