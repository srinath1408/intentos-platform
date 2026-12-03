import { CompareTopProductsAction } from './schemas/compare-top-products.schema.js';

export interface IntentInterpreter {
  interpret(prompt: string): CompareTopProductsAction;
}
