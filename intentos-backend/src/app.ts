import express, { Express } from 'express';
import { SpreeClient } from './clients/spree-client.js';
import { AppConfig } from './config/env.js';
import { ConversationContextStore } from './context/context.types.js';
import { FollowUpResolver } from './context/follow-up-resolver.js';
import { SqliteConversationContextStore } from './context/sqlite-context.store.js';
import { CompareTopProductsExecutor } from './executors/compare-top-products.executor.js';
import { ControlledActionExecutor } from './executors/controlled-action.executor.js';
import { OrderInvestigationExecutor } from './executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from './executors/payment-investigation.executor.js';
import { WorkflowExecutor } from './executors/workflow.executor.js';
import { IntentParser } from './intents/intent-parser.js';
import { LlmIntentAdapter } from './intents/llm-intent-adapter.js';
import { requireServiceAuth } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { createIntentOsRouter } from './routes/intent-os.routes.js';
import { IntentOsService } from './services/intent-os.service.js';
import { SqliteWorkflowActionStore } from './workflows/workflow-action.store.js';

export interface AppDependencies {
  config: AppConfig;
  spreeClient?: SpreeClient;
  contextStore?: ConversationContextStore;
  llmAdapter?: LlmIntentAdapter;
}

export function createApp({ config, spreeClient, contextStore, llmAdapter }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.locals.requestStartMs = Date.now();
    next();
  });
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
  const productExecutor = new CompareTopProductsExecutor(client);
  const paymentExecutor = new PaymentInvestigationExecutor(client);
  const orderExecutor = new OrderInvestigationExecutor(client);
  const workflowExecutor = new WorkflowExecutor(client);
  const dbPath =
    config.CONVERSATION_DB_PATH ??
    (config.NODE_ENV === 'test' ? ':memory:' : 'data/intentos-conversations.sqlite');
  const store =
    contextStore ??
    new SqliteConversationContextStore({
      dbPath,
    });
  const actionStore = new SqliteWorkflowActionStore({
    dbPath,
    staleExecutingThresholdMs: config.SPREE_TIMEOUT_MS * 2,
  });
  const controlledActionExecutor = new ControlledActionExecutor(client, actionStore);
  const adapter =
    llmAdapter ??
    new LlmIntentAdapter({
      apiKey: config.GEMINI_API_KEY,
      model: config.LLM_MODEL,
      timeoutMs: config.LLM_TIMEOUT_MS,
    });
  const service = new IntentOsService(
    parser,
    productExecutor,
    paymentExecutor,
    orderExecutor,
    workflowExecutor,
    store,
    new FollowUpResolver(),
    adapter,
    controlledActionExecutor
  );

  app.use('/api/intent-os', requireServiceAuth(config.INTENTOS_API_TOKEN), createIntentOsRouter(service));

  app.use(errorHandler);
  return app;
}
