import { z } from 'zod';
import { ClarificationActionSchema } from './schemas/clarification.schema.js';
import { IntentAction, IntentActionSchema } from './schemas/intent-action.js';

export const DEFAULT_LLM_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_LLM_TIMEOUT_MS = 4000;
const MAX_PROMPT_CHARS = 500;
const MAX_OUTPUT_TOKENS = 256;

const LlmUnsupportedSchema = z
  .object({
    intent: z.literal('unsupported'),
    reason: z.string().min(1).max(300),
  })
  .strict();

export type LlmInterpretationResult =
  | { ok: true; action: IntentAction }
  | { ok: false; kind: 'unsupported' | 'unavailable'; reason: string };

export interface LlmIntentAdapterOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

const SYSTEM_INSTRUCTION = `You are a strict natural-language intent mapper for IntentOS (Spree Commerce read-only analytics).
Map the user message (which may contain typos, slang, or non-English phrasing) into ONE JSON object matching one of these schemas:
1. compare_top_products: {"intent":"compare_top_products","limit":3,"timePreset":"month_to_date","metrics":["revenue","units_sold","price"],"sortBy":"weighted_score|revenue|units_sold|price","sortDirection":"desc|asc"}
2. investigate_orders (lookup): {"intent":"investigate_orders","mode":"order_lookup","orderIdentifier":"R1072"}
3. investigate_orders (filter): {"intent":"investigate_orders","mode":"filter_orders","filter":"unfulfilled|awaiting_shipment|canceled|multi_shipment","timePreset":"month_to_date","limit":20,"minTotal":optional_number,"maxTotal":optional_number}
4. investigate_orders (summary): {"intent":"investigate_orders","mode":"order_summary","timePreset":"month_to_date"}
5. investigate_payments (lookup): {"intent":"investigate_payments","mode":"order_lookup","orderIdentifier":"R1072"}
6. investigate_payments (failed): {"intent":"investigate_payments","mode":"failed_or_retried_orders","timePreset":"month_to_date","limit":20,"includeVoidedCanceled":true}
7. investigate_payments (summary): {"intent":"investigate_payments","mode":"summary","timePreset":"month_to_date"}
8. execute_workflow: {"intent":"execute_workflow","workflowType":"prioritized_fulfillment_plan","timePreset":"month_to_date","minOrderTotal":5000,"steps":[{"id":"fetch_unfulfilled_orders","operation":"orders.filter_high_value_unfulfilled"},{"id":"verify_payment_readiness","operation":"payments.verify_order_readiness","dependsOn":["fetch_unfulfilled_orders"]},{"id":"check_inventory_stock","operation":"stock.check_levels","dependsOn":["fetch_unfulfilled_orders"]},{"id":"build_fulfillment_plan","operation":"fulfillment.prioritize_plan","dependsOn":["verify_payment_readiness","check_inventory_stock"]}]}
9. clarification_required (when ambiguous): {"intent":"clarification_required","status":"clarification_required","code":"ambiguous_intent|missing_product_comparison_criterion|missing_required_parameter|ambiguous_order_investigation","question":"...","missing_fields":["..."],"possible_interpretations":[],"suggested_prompts":["..."]}
10. unsupported (for mutations, refunds, cancellations, customer PII, or out-of-scope requests): {"intent":"unsupported","reason":"..."}

Allowed timePreset values: today, yesterday, last_7_days, week_to_date, month_to_date, last_month, last_30_days, quarter_to_date, year_to_date.
Never invent order IDs or execute mutations. Return JSON only.`;

export class LlmIntentAdapter {
  private readonly apiKey?: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: LlmIntentAdapterOptions = {}) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_LLM_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  get isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  get providerInfo(): { provider: 'google_gemini'; model: string } {
    return { provider: 'google_gemini', model: this.model };
  }

  async interpret(
    prompt: string,
    hints?: { activeSubject?: string | null; storeCurrency?: string; activeTrack?: string | null }
  ): Promise<LlmInterpretationResult> {
    if (!this.isConfigured) {
      return { ok: false, kind: 'unavailable', reason: 'LLM adapter is not configured' };
    }

    const boundedPrompt = prompt.trim().slice(0, MAX_PROMPT_CHARS);
    const contextHint =
      hints?.activeSubject || hints?.storeCurrency || hints?.activeTrack
        ? `Context hints: activeSubject=${hints.activeSubject ?? 'none'}, activeTrack=${hints.activeTrack ?? 'auto'}, storeCurrency=${hints.storeCurrency ?? 'unknown'}.\n`
        : '';

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model
    )}:generateContent?key=${encodeURIComponent(this.apiKey!)}`;

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
          contents: [
            {
              role: 'user',
              parts: [{ text: `${contextHint}User message: ${boundedPrompt}` }],
            },
          ],
          generationConfig: {
            temperature: 0,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { ok: false, kind: 'unavailable', reason: 'LLM request timed out or failed' };
    }

    if (!response.ok) {
      return {
        ok: false,
        kind: 'unavailable',
        reason: response.status === 429 ? 'LLM rate limit exceeded' : `LLM upstream error (${response.status})`,
      };
    }

    let rawJson: unknown;
    try {
      const payload = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = payload.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text || typeof text !== 'string') {
        return { ok: false, kind: 'unavailable', reason: 'Empty LLM response' };
      }
      const cleaned = text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
      rawJson = JSON.parse(cleaned);
    } catch {
      return { ok: false, kind: 'unavailable', reason: 'Malformed LLM JSON output' };
    }

    const unsupported = LlmUnsupportedSchema.safeParse(rawJson);
    if (unsupported.success) {
      return { ok: false, kind: 'unsupported', reason: unsupported.data.reason };
    }

    const actionParsed = IntentActionSchema.safeParse(rawJson);
    if (actionParsed.success) {
      return { ok: true, action: actionParsed.data };
    }

    const clarificationParsed = ClarificationActionSchema.safeParse(rawJson);
    if (clarificationParsed.success) {
      return { ok: true, action: clarificationParsed.data };
    }

    return { ok: false, kind: 'unavailable', reason: 'LLM output failed IntentAction schema validation' };
  }
}
