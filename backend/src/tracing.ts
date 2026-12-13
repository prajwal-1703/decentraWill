// Imported first by every entry point: instrumentation has to patch http/express before they load.
import { JsonLogger, startTracing } from './common/observability';

startTracing(process.env.OTEL_SERVICE_NAME || (process.argv[1]?.includes('worker') ? 'decentrawill-worker' : 'decentrawill-api'), new JsonLogger());
