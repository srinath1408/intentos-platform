import { IntentAction } from './schemas/intent-action.js';

export interface IntentInterpreter {
  interpret(prompt: string): IntentAction;
}
