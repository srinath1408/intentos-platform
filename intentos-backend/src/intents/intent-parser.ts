import { DeterministicIntentInterpreter } from './deterministic-intent-interpreter.js';
import { IntentInterpreter } from './intent-interpreter.js';
import { CompareTopProductsAction } from './schemas/compare-top-products.schema.js';

export class IntentParser implements IntentInterpreter {
  private readonly interpreter = new DeterministicIntentInterpreter();

  interpret(prompt: string): CompareTopProductsAction {
    return this.interpreter.interpret(prompt);
  }

  parse(prompt: string): CompareTopProductsAction {
    return this.interpret(prompt);
  }
}
