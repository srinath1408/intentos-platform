import { Router } from 'express';
import { z } from 'zod';
import { UnauthorizedError } from '../config/env.js';
import { getAuthContext } from '../middleware/auth.js';
import { ProductIntelligenceService } from '../services/product-intelligence.service.js';

const QueryBodySchema = z.object({
  prompt: z.string().trim().min(1, 'prompt is required').max(500, 'prompt is too long'),
});

export function createIntentOsRouter(service: ProductIntelligenceService): Router {
  const router = Router();

  router.post('/query', async (req, res, next) => {
    try {
      const authContext = getAuthContext(res);
      if (!authContext) {
        throw new UnauthorizedError('Authentication required');
      }

      const { prompt } = QueryBodySchema.parse(req.body);
      const result = await service.handlePrompt(prompt, authContext);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
