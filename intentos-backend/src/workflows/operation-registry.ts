import { z } from 'zod';
import { SpreeClient, SpreeRequestAuth } from '../clients/spree-client.js';

export type OperationKind = 'read' | 'transform' | 'write';

export interface OperationExecutionContext {
  spreeClient: SpreeClient;
  auth: SpreeRequestAuth;
  storeTimezone: string;
  storeCurrency: string;
  signal?: AbortSignal;
}

export interface RegisteredOperation<TInput = unknown, TOutput = unknown> {
  id: string;
  kind: OperationKind;
  description: string;
  requiredPermissions: string[];
  inputSchema: z.ZodType<TInput>;
  outputSchema: z.ZodType<TOutput>;
  execute: (input: TInput, ctx: OperationExecutionContext) => Promise<TOutput>;
}

export class OperationRegistry {
  private readonly operations = new Map<string, RegisteredOperation<any, any>>();

  register<TInput, TOutput>(operation: RegisteredOperation<TInput, TOutput>): this {
    if (operation.kind !== 'read' && operation.kind !== 'transform' && operation.kind !== 'write') {
      throw new Error(`Unsupported operation kind: ${String(operation.kind)}`);
    }
    if (this.operations.has(operation.id)) {
      throw new Error(`Operation "${operation.id}" is already registered`);
    }
    this.operations.set(operation.id, operation);
    return this;
  }

  get(id: string): RegisteredOperation<any, any> | undefined {
    return this.operations.get(id);
  }

  has(id: string): boolean {
    return this.operations.has(id);
  }

  list(): Array<Pick<RegisteredOperation, 'id' | 'kind' | 'description' | 'requiredPermissions'>> {
    return Array.from(this.operations.values()).map((op) => ({
      id: op.id,
      kind: op.kind,
      description: op.description,
      requiredPermissions: op.requiredPermissions,
    }));
  }
}
