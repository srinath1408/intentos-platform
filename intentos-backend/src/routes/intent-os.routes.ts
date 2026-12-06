import { Router } from 'express';
import { z } from 'zod';
import { UnauthorizedError } from '../config/env.js';
import { getAuthContext } from '../middleware/auth.js';
import { IntentOsService } from '../services/intent-os.service.js';

const QueryBodySchema = z.object({
  prompt: z.string().trim().min(1, 'prompt is required').max(500, 'prompt is too long'),
  context_id: z.string().uuid('context_id must be a valid UUID').optional(),
  investigation_track: z.enum(['auto', 'products', 'orders', 'payments', 'fulfillment']).optional(),
});

const ListConversationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const ConversationParamsSchema = z.object({
  contextId: z.string().uuid('contextId must be a valid UUID'),
});

const MessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(40).optional(),
  before_sequence: z.coerce.number().int().min(1).optional(),
});

const ActionParamsSchema = z.object({
  actionId: z.string().min(1, 'actionId is required'),
});

const ConfirmActionBodySchema = z
  .object({
    payload_hash: z
      .string({ required_error: 'payload_hash is required' })
      .trim()
      .regex(/^[a-f0-9]{64}$/, 'payload_hash must be a 64-character lowercase hex SHA-256 hash'),
  })
  .strict();

export function createIntentOsRouter(service: IntentOsService): Router {
  const router = Router();

  router.post('/query', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }

      const { prompt, context_id, investigation_track } = QueryBodySchema.parse(req.body);
      const result = await service.handlePrompt(prompt, authContext, context_id, investigation_track);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/conversations', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { limit, offset } = ListConversationsQuerySchema.parse(req.query);
      const result = await service.listConversations(authContext, { limit, offset });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/conversations/:contextId/messages', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { contextId } = ConversationParamsSchema.parse(req.params);
      const { limit, before_sequence } = MessagesQuerySchema.parse(req.query);
      const result = await service.getConversationMessages(contextId, authContext, {
        limit,
        beforeSequence: before_sequence,
      });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/actions/:actionId/confirm', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { actionId } = ActionParamsSchema.parse(req.params);
      const { payload_hash } = ConfirmActionBodySchema.parse(req.body);
      const result = await service.confirmAction(actionId, authContext, payload_hash);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/actions/:actionId/cancel', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { actionId } = ActionParamsSchema.parse(req.params);
      const result = await service.cancelAction(actionId, authContext);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/actions/:actionId/reconcile', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { actionId } = ActionParamsSchema.parse(req.params);
      const result = await service.reconcileAction(actionId, authContext);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/actions', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }
      const { limit, offset } = ListConversationsQuerySchema.parse(req.query);
      const result = await service.listActionHistory(authContext, { limit, offset });
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
