import express, { Express } from 'express';
import { SpreeClient } from './clients/spree-client.js';
import { AppConfig } from './config/env.js';
import { CompareTopProductsExecutor } from './executors/compare-top-products.executor.js';
import { IntentParser } from './intents/intent-parser.js';
import { requireServiceAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { createIntentOsRouter } from './routes/intent-os.routes.js';
import { ProductIntelligenceService } from './services/product-intelligence.service.js';

export interface AppDependencies {
  config: AppConfig;
  spreeClient?: SpreeClient;
}

export function createApp({ config, spreeClient }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'intentos-backend' });
  });

  const client =
    spreeClient ??
    new SpreeClient({
      baseUrl: config.SPREE_API_URL,
      apiKey: config.SPREE_API_KEY,
      adminToken: config.SPREE_ADMIN_TOKEN,
      storeId: config.SPREE_STORE_ID,
      timeoutMs: config.SPREE_TIMEOUT_MS,
    });

  const parser = new IntentParser();
  const executor = new CompareTopProductsExecutor(client);
  const service = new ProductIntelligenceService(parser, executor);

  app.use('/api/intent-os', requireServiceAuth(config.INTENTOS_API_TOKEN), createIntentOsRouter(service));

  app.use(errorHandler);
  return app;
}
