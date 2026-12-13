// Loaded before any application module (jest "setupFiles"). Tests always run
// against the dedicated decentrawill_test database, never the dev database.
import * as os from 'os';
import * as path from 'path';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://decentrawill:decentrawill_secure_pass@localhost:5434/decentrawill_test?schema=public';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://localhost:6380';
process.env.QUEUE_PREFIX = 'dw-test';
process.env.WORKERS_IN_API = 'false';
// TEST_BLOCKCHAIN_MODE=live runs the suites against a real node (see docs/testing.md).
process.env.BLOCKCHAIN_MODE = process.env.TEST_BLOCKCHAIN_MODE || 'simulated';
process.env.STORAGE_PROVIDER = 'local';
process.env.STORAGE_LOCAL_DIR = path.join(os.tmpdir(), 'decentrawill-test-vault');
process.env.MAX_UPLOAD_BYTES = String(1024 * 1024);
process.env.RATE_LIMIT_PER_MINUTE = '100000';
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '100000';
process.env.NOTIFICATION_PROVIDER = 'mock';
