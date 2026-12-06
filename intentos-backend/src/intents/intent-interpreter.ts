import { ExplicitInvestigationTrack } from '../context/context.types.js';
import { IntentAction } from './schemas/intent-action.js';

export interface InterpretOptions {
  track?: ExplicitInvestigationTrack;
}

export interface IntentInterpreter {
  interpret(prompt: string, options?: InterpretOptions): IntentAction;
}
