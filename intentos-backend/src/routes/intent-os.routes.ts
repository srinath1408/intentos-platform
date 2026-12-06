import { Router } from 'express';
import { z } from 'zod';
import { UnauthorizedError } from '../config/env.js';
import { getAuthContext } from '../middleware/auth.js';
import { IntentOsService } from '../services/intent-os.service.js';

const QueryBodySchema = z.object({
  prompt: z.string().trim().min(1, 'prompt is required').max(500, 'prompt is too long'),
  context_id: z.string().uuid('context_id must be a valid UUID').optional(),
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

export function createIntentOsRouter(service: IntentOsService): Router {
  const router = Router();

  router.post('/query', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }

      const { prompt, context_id } = QueryBodySchema.parse(req.body);
      const result = await service.handlePrompt(prompt, authContext, context_id);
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

  return router;
}
