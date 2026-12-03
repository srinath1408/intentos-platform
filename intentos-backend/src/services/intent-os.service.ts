import { CompareTopProductsExecutor } from '../executors/compare-top-products.executor.js';
import { OrderInvestigationExecutor } from '../executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../executors/payment-investigation.executor.js';
import { IntentInterpreter } from '../intents/intent-interpreter.js';
import { IntentActionSchema } from '../intents/schemas/intent-action.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { IntentOSResponse } from '../types/intent.js';
import { SpreeStore } from '../types/spree.js';

export class IntentOsService {
  constructor(
    private readonly interpreter: IntentInterpreter,
    private readonly productExecutor: CompareTopProductsExecutor,
    private readonly paymentExecutor: PaymentInvestigationExecutor,
    private readonly orderExecutor?: OrderInvestigationExecutor
  ) {}

  async handlePrompt(
    prompt: string,
    authContext: IntentOsAuthContext = { mode: 'service' }
  ): Promise<IntentOSResponse> {
    let verifiedStore: SpreeStore | undefined;

    if (authContext.mode === 'user_jwt') {
      // Authenticate user and store access with Spree before parsing or executing any business intent.
      verifiedStore = await this.productExecutor.authenticateUser(authContext);
    }

    const parsedIntent = this.interpreter.interpret(prompt);
    const validatedAction = IntentActionSchema.parse(parsedIntent);

    switch (validatedAction.intent) {
      case 'compare_top_products':
        return this.productExecutor.execute(validatedAction, authContext, verifiedStore);
      case 'investigate_payments':
        return this.paymentExecutor.execute(validatedAction, authContext, verifiedStore);
      case 'investigate_orders':
        if (!this.orderExecutor) {
          throw new Error('OrderInvestigationExecutor is not configured');
        }
        return this.orderExecutor.execute(validatedAction, authContext, verifiedStore);
    }
  }
}
