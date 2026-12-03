import { DeterministicIntentInterpreter } from './deterministic-intent-interpreter.js';
import { IntentInterpreter } from './intent-interpreter.js';
import { IntentAction } from './schemas/investigate-payments.schema.js';

export class IntentParser implements IntentInterpreter {
  private readonly interpreter = new DeterministicIntentInterpreter();

  interpret(prompt: string): IntentAction {
    return this.interpreter.interpret(prompt);
  }

  parse(prompt: string): IntentAction {
    return this.interpret(prompt);
  }
}
