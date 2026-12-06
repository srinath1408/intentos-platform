import { z } from 'zod';

export const ClarificationCodeSchema = z.enum([
  'ambiguous_order_investigation',
  'missing_product_comparison_criterion',
  'ambiguous_intent',
  'missing_required_parameter',
]);

export type ClarificationCode = z.infer<typeof ClarificationCodeSchema>;

export const ClarificationInterpretationSchema = z
  .object({
    intent: z.string().min(1),
    label: z.string().min(1),
    description: z.string().min(1),
    example_prompt: z.string().min(1),
  })
  .strict();

export const ClarificationActionSchema = z
  .object({
    intent: z.literal('clarification_required'),
    status: z.literal('clarification_required'),
    code: ClarificationCodeSchema,
    question: z.string().min(1),
    missing_fields: z.array(z.string()),
    possible_interpretations: z.array(ClarificationInterpretationSchema),
    suggested_prompts: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type ClarificationAction = z.infer<typeof ClarificationActionSchema>;
