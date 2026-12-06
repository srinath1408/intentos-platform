import { WorkflowStepResult } from '../types/intent.js';

export interface WorkflowRunRecord {
  workflow_run_id: string;
  workflow_type: string;
  status: 'completed' | 'partial' | 'failed' | 'uncertain';
  spree_auth_mode: 'user_jwt' | 'service_api_key' | 'admin_bearer_token';
  started_at: string;
  completed_at: string;
  steps: WorkflowStepResult[];
}

export class WorkflowHistoryStore {
  private readonly runs: WorkflowRunRecord[] = [];

  constructor(private readonly maxEntries: number = 50) {}

  record(entry: WorkflowRunRecord): void {
    this.runs.push(entry);
    while (this.runs.length > this.maxEntries) {
      this.runs.shift();
    }
  }

  getById(runId: string): WorkflowRunRecord | undefined {
    return this.runs.find((r) => r.workflow_run_id === runId);
  }

  listRecent(limit: number = 20): WorkflowRunRecord[] {
    return this.runs.slice(-limit).reverse();
  }

  size(): number {
    return this.runs.length;
  }
}
