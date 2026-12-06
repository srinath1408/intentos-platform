import { DeterministicIntentInterpreter } from './deterministic-intent-interpreter.js';
import { IntentInterpreter, InterpretOptions } from './intent-interpreter.js';
import { IntentAction } from './schemas/intent-action.js';

export class IntentParser implements IntentInterpreter {
  private readonly interpreter = new DeterministicIntentInterpreter();

  interpret(prompt: string, options?: InterpretOptions): IntentAction {
    return this.interpreter.interpret(prompt, options);
  }

  parse(prompt: string, options?: InterpretOptions): IntentAction {
    return this.interpret(prompt, options);
  }
}
