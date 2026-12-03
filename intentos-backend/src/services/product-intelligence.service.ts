import { CompareTopProductsExecutor } from '../executors/compare-top-products.executor.js';
import { IntentInterpreter } from '../intents/intent-interpreter.js';
import { CompareTopProductsActionSchema } from '../intents/schemas/compare-top-products.schema.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { ProductIntelligenceResponse } from '../types/intent.js';

export class ProductIntelligenceService {
  constructor(
    private readonly interpreter: IntentInterpreter,
    private readonly executor: CompareTopProductsExecutor
  ) {}

  async handlePrompt(
    prompt: string,
    authContext: IntentOsAuthContext = { mode: 'service' }
  ): Promise<ProductIntelligenceResponse> {
    if (authContext.mode === 'user_jwt') {
      // Authenticate user and store access with Spree before parsing or executing any business intent.
      const verifiedStore = await this.executor.authenticateUser(authContext);
      const parsedIntent = this.interpreter.interpret(prompt);
      const validatedAction = CompareTopProductsActionSchema.parse(parsedIntent);
      return this.executor.execute(validatedAction, authContext, verifiedStore);
    }

    const parsedIntent = this.interpreter.interpret(prompt);
    const validatedAction = CompareTopProductsActionSchema.parse(parsedIntent);
    return this.executor.execute(validatedAction, authContext);
  }
}
