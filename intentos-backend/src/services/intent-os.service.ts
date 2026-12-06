import {
  AppError,
  SpreeApiError,
  UnsupportedIntentError,
  ValidationError,
} from '../config/env.js';
import { toAppendTurnInput, toResponseContextMetadata } from '../context/context.mapper.js';
import {
  ConversationContext,
  ConversationContextStore,
  ConversationHistoryStore,
  ExplicitInvestigationTrack,
  InvestigationTrack,
} from '../context/context.types.js';
import { FollowUpResolver } from '../context/follow-up-resolver.js';
import { resolveStoreCurrency } from '../domain/money.js';
import { CompareTopProductsExecutor } from '../executors/compare-top-products.executor.js';
import { ControlledActionExecutor } from '../executors/controlled-action.executor.js';
import { OrderInvestigationExecutor } from '../executors/order-investigation.executor.js';
import { PaymentInvestigationExecutor } from '../executors/payment-investigation.executor.js';
import { WorkflowExecutor } from '../executors/workflow.executor.js';
import { generateFailedQuerySuggestions } from '../intents/failed-query-suggestions.js';
import { IntentInterpreter } from '../intents/intent-interpreter.js';
import { LlmIntentAdapter } from '../intents/llm-intent-adapter.js';
import { IntentAction, IntentActionSchema } from '../intents/schemas/intent-action.js';
import { IntentOsAuthContext } from '../middleware/auth.js';
import { VerifiedUserPrincipal } from '../types/auth.js';
import { IntentOSResponse } from '../types/intent.js';
import { SpreeMe, SpreeStore } from '../types/spree.js';

const DISALLOWED_MUTATION_OR_DOMAIN_PATTERN =
  /\b(delete|remove|cancel|refund|capture|void|create|update|edit|modify|drop|select\s+\*|insert|retry\s+(?:the\s+)?payment|charge|repay|ship|fulfill|deliver|customers?|emails?|invoices?|returns?|margin|profit|cost|inventory|stock|categories?|brands?)\b/i;

function isHistoryStore(store?: ConversationContextStore): store is ConversationHistoryStore {
  return Boolean(
    store &&
      typeof (store as ConversationHistoryStore).listConversations === 'function' &&
      typeof (store as ConversationHistoryStore).getMessages === 'function'
  );
}

export class IntentOsService {
  constructor(
    private readonly interpreter: IntentInterpreter,
    private readonly productExecutor: CompareTopProductsExecutor,
    private readonly paymentExecutor: PaymentInvestigationExecutor,
    private readonly orderExecutor?: OrderInvestigationExecutor,
    private readonly workflowExecutor?: WorkflowExecutor,
    private readonly contextStore?: ConversationContextStore,
    private readonly followUpResolver: FollowUpResolver = new FollowUpResolver(),
    private readonly llmAdapter?: LlmIntentAdapter,
    private readonly controlledActionExecutor?: ControlledActionExecutor
  ) {}

  async handlePrompt(
    prompt: string,
    authContext: IntentOsAuthContext = { mode: 'service' },
    contextId?: string,
    investigationTrack?: InvestigationTrack
  ): Promise<IntentOSResponse> {
    if (authContext.mode === 'service') {
      if (contextId !== undefined) {
        throw new ValidationError('context_id is not supported in service mode');
      }
      const serviceTrack =
        investigationTrack && investigationTrack !== 'auto' ? investigationTrack : undefined;
      try {
        let validatedAction: IntentAction;
        try {
          validatedAction = IntentActionSchema.parse(
            this.interpreter.interpret(prompt, serviceTrack ? { track: serviceTrack } : undefined)
          );
        } catch (err) {
          if (
            err instanceof UnsupportedIntentError &&
            this.llmAdapter?.isConfigured &&
            !DISALLOWED_MUTATION_OR_DOMAIN_PATTERN.test(prompt)
          ) {
            const llmRes = await this.llmAdapter.interpret(prompt);
            if (llmRes.ok) {
              validatedAction = IntentActionSchema.parse(llmRes.action);
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
        return await this.executeValidatedAction(validatedAction, authContext);
      } catch (err) {
        throw this.enrichErrorWithSuggestions(err, {
          prompt,
          track: serviceTrack ?? null,
          authMode: 'service',
        });
      }
    }

    // Authenticate store access and resolve verified user identity with Spree before any context lookup or intent execution.
    const verified = await this.productExecutor.resolveVerifiedPrincipal(authContext);
    const verifiedStore: SpreeStore = verified.store;
    const verifiedMe: SpreeMe = verified.me;
    const verifiedPrincipal: VerifiedUserPrincipal = verified.principal;

    let existingContext: ConversationContext | null = null;
    if (contextId !== undefined) {
      if (!this.contextStore) {
        throw new AppError(404, 'context_not_found_or_expired', 'Conversation context not found or expired');
      }
      existingContext = await this.contextStore.get(contextId, verifiedPrincipal);
      if (!existingContext) {
        throw new AppError(404, 'context_not_found_or_expired', 'Conversation context not found or expired');
      }
    }

    const effectiveTrack: ExplicitInvestigationTrack | null =
      investigationTrack === 'auto'
        ? null
        : (investigationTrack ?? existingContext?.activeTrack ?? null);

    let validatedAction: IntentAction;
    let response: IntentOSResponse;
    try {
      let standaloneResult: { ok: true; action: IntentAction } | { ok: false; error: unknown };
      try {
        const parsedIntent = this.interpreter.interpret(
          prompt,
          effectiveTrack ? { track: effectiveTrack } : undefined
        );
        standaloneResult = { ok: true, action: IntentActionSchema.parse(parsedIntent) };
      } catch (error) {
        standaloneResult = { ok: false, error };
      }

      const storeCurrency = resolveStoreCurrency(verifiedStore);
      const resolution = this.followUpResolver.resolve({
        prompt,
        principal: verifiedPrincipal,
        context: existingContext,
        standaloneResult,
        storeCurrency,
        activeTrack: effectiveTrack,
      });

      let resolvedAction: IntentAction;
      if (resolution.outcome === 'unsupported_intent') {
        if (
          this.llmAdapter?.isConfigured &&
          !DISALLOWED_MUTATION_OR_DOMAIN_PATTERN.test(prompt)
        ) {
          const llmRes = await this.llmAdapter.interpret(prompt, {
            activeSubject: existingContext?.activeSubject ?? null,
            activeTrack: effectiveTrack,
            storeCurrency,
          });
          if (llmRes.ok) {
            resolvedAction = IntentActionSchema.parse(llmRes.action);
          } else if (llmRes.kind === 'unsupported') {
            throw new UnsupportedIntentError(llmRes.reason);
          } else if (!standaloneResult.ok && standaloneResult.error instanceof UnsupportedIntentError) {
            throw standaloneResult.error;
          } else {
            throw new UnsupportedIntentError(resolution.reason);
          }
        } else if (!standaloneResult.ok && standaloneResult.error instanceof UnsupportedIntentError) {
          throw standaloneResult.error;
        } else {
          throw new UnsupportedIntentError(resolution.reason);
        }
      } else {
        resolvedAction = resolution.action;
      }

      validatedAction = IntentActionSchema.parse(resolvedAction);
      response = await this.executeValidatedAction(
        validatedAction,
        authContext,
        verifiedStore,
        verifiedPrincipal,
        verifiedMe,
        contextId
      );
    } catch (err) {
      throw this.enrichErrorWithSuggestions(err, {
        prompt,
        track: effectiveTrack,
        authMode: 'user_jwt',
        permissionKeys: verifiedMe.permission_keys,
      });
    }

    if (!this.contextStore) {
      return response;
    }

    const turnInput = toAppendTurnInput(validatedAction, response, effectiveTrack);
    const savedContext =
      contextId !== undefined
        ? await this.contextStore.appendTurn(contextId, verifiedPrincipal, turnInput)
        : await this.contextStore.create(verifiedPrincipal, turnInput);

    if (!savedContext) {
      throw new AppError(404, 'context_not_found_or_expired', 'Conversation context not found or expired');
    }

    const responseWithContext: IntentOSResponse = {
      ...response,
      context: toResponseContextMetadata(savedContext),
    };

    if (isHistoryStore(this.contextStore) && this.contextStore.recordExchange) {
      await this.contextStore.recordExchange(
        savedContext.contextId,
        verifiedPrincipal,
        prompt,
        responseWithContext
      );
    }

    return responseWithContext;
  }

  async listConversations(
    authContext: IntentOsAuthContext,
    options?: { limit?: number; offset?: number }
  ) {
    if (authContext.mode !== 'user_jwt') {
      throw new ValidationError('Conversation history is not available in service mode');
    }
    const principal = await this.productExecutor.resolveVerifiedHistoryPrincipal(authContext);
    if (!isHistoryStore(this.contextStore)) {
      return { conversations: [], has_more: false };
    }
    return this.contextStore.listConversations(principal, options);
  }

  async getConversationMessages(
    contextId: string,
    authContext: IntentOsAuthContext,
    options?: { limit?: number; beforeSequence?: number }
  ) {
    if (authContext.mode !== 'user_jwt') {
      throw new ValidationError('Conversation history is not available in service mode');
    }
    const principal = await this.productExecutor.resolveVerifiedHistoryPrincipal(authContext);
    if (!isHistoryStore(this.contextStore)) {
      throw new AppError(404, 'context_not_found_or_expired', 'Conversation context not found or expired');
    }
    const page = await this.contextStore.getMessages(contextId, principal, options);
    if (!page) {
      throw new AppError(404, 'context_not_found_or_expired', 'Conversation context not found or expired');
    }
    return page;
  }

  async confirmAction(
    actionId: string,
    authContext: IntentOsAuthContext,
    expectedPayloadHash: string
  ) {
    if (!this.controlledActionExecutor) {
      throw new Error('ControlledActionExecutor is not configured');
    }
    return this.controlledActionExecutor.confirm(actionId, authContext, expectedPayloadHash);
  }

  async cancelAction(actionId: string, authContext: IntentOsAuthContext) {
    if (!this.controlledActionExecutor) {
      throw new Error('ControlledActionExecutor is not configured');
    }
    return this.controlledActionExecutor.cancel(actionId, authContext);
  }

  async reconcileAction(actionId: string, authContext: IntentOsAuthContext) {
    if (!this.controlledActionExecutor) {
      throw new Error('ControlledActionExecutor is not configured');
    }
    return this.controlledActionExecutor.reconcile(actionId, authContext);
  }

  async listActionHistory(
    authContext: IntentOsAuthContext,
    options?: { limit?: number; offset?: number }
  ) {
    if (!this.controlledActionExecutor) {
      return { actions: [], has_more: false };
    }
    return this.controlledActionExecutor.listHistory(authContext, options);
  }

  private enrichErrorWithSuggestions(
    err: unknown,
    context: {
      prompt: string;
      track: ExplicitInvestigationTrack | null;
      authMode: 'user_jwt' | 'service';
      permissionKeys?: string[];
    }
  ): unknown {
    if (!(err instanceof AppError) || err.statusCode >= 500) {
      return err;
    }

    const suggestions = generateFailedQuerySuggestions({
      prompt: context.prompt,
      errorCode: err.code,
      statusCode: err.statusCode,
      track: context.track,
      authMode: context.authMode,
      permissionKeys: context.permissionKeys,
      operationRegistry: this.workflowExecutor?.operationRegistry,
      interpreter: this.interpreter,
    });

    if (suggestions.length === 0) {
      return err;
    }

    const existingDetails =
      err.details && typeof err.details === 'object' && !Array.isArray(err.details)
        ? (err.details as Record<string, unknown>)
        : {};
    const nextDetails = { ...existingDetails, suggestions };

    if (err instanceof UnsupportedIntentError) {
      return new UnsupportedIntentError(err.message, nextDetails);
    }
    if (err instanceof ValidationError) {
      return new ValidationError(err.message, nextDetails);
    }
    if (err instanceof SpreeApiError) {
      return new SpreeApiError(err.statusCode, err.message, nextDetails);
    }
    return new AppError(err.statusCode, err.code, err.message, nextDetails);
  }

  private async executeValidatedAction(
    validatedAction: IntentAction,
    authContext: IntentOsAuthContext,
    verifiedStore?: SpreeStore,
    verifiedPrincipal?: VerifiedUserPrincipal,
    verifiedMe?: SpreeMe,
    contextId?: string
  ): Promise<IntentOSResponse> {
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
      case 'execute_workflow':
        if (!this.workflowExecutor) {
          throw new Error('WorkflowExecutor is not configured');
        }
        return this.workflowExecutor.execute(validatedAction, authContext, verifiedStore);
      case 'propose_action':
        if (!this.controlledActionExecutor) {
          throw new Error('ControlledActionExecutor is not configured');
        }
        if (authContext.mode !== 'user_jwt' || !verifiedPrincipal || !verifiedStore) {
          throw new AppError(401, 'unauthorized', 'Authenticated user_jwt mode is required for controlled actions');
        }
        return this.controlledActionExecutor.preview(
          validatedAction,
          authContext,
          verifiedPrincipal,
          verifiedStore,
          verifiedMe,
          contextId
        );
      case 'clarification_required':
        return {
          ...validatedAction,
          authorization_context: {
            spree_auth_mode: authContext.mode === 'user_jwt' ? 'user_jwt' : this.productExecutor.authMode,
            per_user_rbac_propagated: authContext.mode === 'user_jwt',
          },
        };
    }
  }
}
