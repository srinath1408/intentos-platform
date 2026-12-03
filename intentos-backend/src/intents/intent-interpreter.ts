import { IntentAction } from './schemas/investigate-payments.schema.js';

export interface IntentInterpreter {
  interpret(prompt: string): IntentAction;
}
