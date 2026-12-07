import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@spree/dashboard-ui'
import { AlertTriangleIcon, ClockIcon } from '@spree/dashboard-ui/icons'
import {
  type PrioritizedOrderPlanItem,
  type WorkflowExecutionResponse,
  type WorkflowStepResult,
} from '../../hooks/use-intent-os-query'
import { formatDateTimeInStoreTimezone, formatReportingPreset } from './product-methodology'

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(amount)
  } catch {
    return `${currency} ${amount.toFixed(2)}`
  }
}

function getWorkflowStatusVariant(
  status: WorkflowExecutionResponse['status']
): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'completed') return 'secondary'
  if (status === 'failed') return 'destructive'
  return 'outline'
}

function getStepDisplayName(operation: string): string {
  switch (operation) {
    case 'orders.filter_high_value_unfulfilled':
      return 'Find high-value unfulfilled orders'
    case 'payments.verify_order_readiness':
      return 'Verify payment readiness'
    case 'stock.check_levels':
      return 'Check inventory stock availability'
    case 'fulfillment.prioritize_plan':
      return 'Build prioritized fulfillment plan'
    default:
      return operation
  }
}

function getWorkflowStatusLabel(status: WorkflowExecutionResponse['status']): string {
  switch (status) {
    case 'completed':
      return 'Completed'
    case 'partial':
      return 'Partial results'
    case 'failed':
      return 'Failed'
  }
}

function getStepStatusBadge(
  step: WorkflowStepResult
): {
  label: string
  variant: 'default' | 'secondary' | 'destructive' | 'outline'
  className?: string
} {
  switch (step.status) {
    case 'completed':
      return { label: 'Completed', variant: 'secondary' }
    case 'failed':
      if (step.error?.status_code === 401 || step.error?.status_code === 403) {
        return {
          label: 'Unavailable',
          variant: 'outline',
          className: 'border-amber-500/50 text-amber-700 dark:text-amber-400',
        }
      }
      return { label: 'Failed', variant: 'destructive' }
    case 'blocked':
      return {
        label: 'Blocked',
        variant: 'outline',
        className: 'border-amber-500/50 text-amber-700 dark:text-amber-400',
      }
    case 'skipped':
      return { label: 'Skipped', variant: 'outline' }
    case 'running':
      return { label: 'Running', variant: 'default' }
    case 'pending':
      return { label: 'Pending', variant: 'outline' }
  }
}

function getFriendlyStepFailureMessage(step: WorkflowStepResult): string | null {
  if (!step.error && step.status !== 'blocked') return null
  if (step.status === 'blocked') {
    return 'Skipped because an earlier required step could not finish.'
  }
  if (step.error?.status_code === 401 || step.error?.status_code === 403) {
    return 'Permission to view this data is unavailable, so missing fields are marked as unknown.'
  }
  return 'This check could not be completed just now. Missing fields are marked as unknown.'
}

function getPaymentReadinessBadge(readiness: PrioritizedOrderPlanItem['payment_readiness']): {
  label: string
  variant: 'default' | 'secondary' | 'destructive' | 'outline'
} {
  switch (readiness) {
    case 'paid':
      return { label: 'Payment ready (paid)', variant: 'secondary' }
    case 'unpaid_or_failed':
      return { label: 'Payment not ready', variant: 'destructive' }
    case 'unknown_unverified':
      return { label: 'Payment readiness unknown', variant: 'outline' }
  }
}

function getStockStatusBadge(status: PrioritizedOrderPlanItem['stock_status']): {
  label: string
  variant: 'default' | 'secondary' | 'destructive' | 'outline'
} {
  switch (status) {
    case 'in_stock':
      return { label: 'Stock: In stock', variant: 'secondary' }
    case 'insufficient_stock':
      return { label: 'Stock: Low stock', variant: 'destructive' }
    case 'out_of_stock':
      return { label: 'Stock: Out of stock', variant: 'destructive' }
    case 'unavailable':
      return { label: 'Stock: Unavailable', variant: 'outline' }
    case 'unknown':
      return { label: 'Stock: Unknown', variant: 'outline' }
  }
}

export function WorkflowResults({ data }: { data: WorkflowExecutionResponse }) {
  const plan = data.result
  const optionalFailedSteps = data.steps.filter((s) => s.status === 'failed')
  const planItems = plan?.plan_items ?? []
  const readyCount = planItems.filter(
    (item) => item.payment_readiness === 'paid' && item.stock_status === 'in_stock'
  ).length
  const attentionCount = planItems.filter(
    (item) =>
      item.payment_readiness === 'unpaid_or_failed' ||
      item.stock_status === 'insufficient_stock' ||
      item.stock_status === 'out_of_stock'
  ).length
  const unknownCount = Math.max(0, planItems.length - readyCount - attentionCount)

  return (
    <div className="space-y-4">
      {data.status === 'partial' ? (
        <Alert>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Partial results available</AlertTitle>
          <AlertDescription>
            The prioritized fulfillment plan was generated using the available order data, while{' '}
            {optionalFailedSteps.length > 0
              ? optionalFailedSteps.map((s) => getStepDisplayName(s.operation).toLowerCase()).join(' and ')
              : 'one or more optional checks'}{' '}
            could not be completed. Missing payment or stock details are marked as unknown.
          </AlertDescription>
        </Alert>
      ) : null}

      {data.status === 'failed' ? (
        <Alert variant="destructive">
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Workflow failed</AlertTitle>
          <AlertDescription>
            A required workflow step failed, so the fulfillment plan could not be generated.
          </AlertDescription>
        </Alert>
      ) : null}

      {plan?.coverage?.truncated ? (
        <Alert>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Partial order coverage</AlertTitle>
          <AlertDescription>
            {plan.coverage.coverage_warning ??
              `Scanned ${plan.coverage.orders_scanned} of up to ${plan.coverage.maximum_orders} orders.`}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3">
        <div>
          <h3 className="text-base font-semibold tracking-tight">
            Workflow: Prioritized Fulfillment Plan
          </h3>
          <p className="text-xs text-muted-foreground">
            {formatReportingPreset(data.period.preset)} · {data.currency}
            {plan ? ` · ${plan.coverage.orders_scanned} orders scanned` : ''}
          </p>
        </div>
        <Badge variant={getWorkflowStatusVariant(data.status)}>
          {getWorkflowStatusLabel(data.status)}
        </Badge>
      </div>

      {data.status !== 'failed' && plan ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 divide-y rounded-lg border bg-muted/20 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="px-4 py-3">
              <div className="text-xs text-muted-foreground">Ready to Ship</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{readyCount}</div>
            </div>
            <div className="px-4 py-3">
              <div className="text-xs text-muted-foreground">Needs Attention</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{attentionCount}</div>
            </div>
            <div className="px-4 py-3">
              <div className="text-xs text-muted-foreground">Partial / Unknown</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums">{unknownCount}</div>
            </div>
          </div>

          {plan.plan_items.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              No unfulfilled orders matched the workflow threshold and period.
            </div>
          ) : (
            <div className="divide-y rounded-lg border bg-card">
              {plan.plan_items.map((item) => {
                const paymentBadge = getPaymentReadinessBadge(item.payment_readiness)
                const stockBadge = getStockStatusBadge(item.stock_status)

                return (
                  <div key={item.order_number} className="px-4 py-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
                            Priority #{item.priority_rank}
                          </span>
                          <span className="font-mono text-sm font-semibold">
                            {item.order_number}
                          </span>
                          <Badge variant={paymentBadge.variant}>{paymentBadge.label}</Badge>
                          <Badge variant={stockBadge.variant}>{stockBadge.label}</Badge>
                        </div>
                        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                          <span>
                            Created: {formatDateTimeInStoreTimezone(item.created_at, data.period.timezone)}
                          </span>
                          <span>Fulfillment: {item.fulfillment_status ?? 'unknown'}</span>
                        </div>
                      </div>

                      <div className="text-right text-sm font-semibold tabular-nums">
                        {formatMoney(item.total, item.currency)}
                      </div>
                    </div>

                    {item.items.length > 0 ? (
                      <details className="mt-2.5 rounded-md border bg-muted/15 px-3 py-2 text-xs">
                        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                          Line items &amp; stock ({item.items.length})
                        </summary>
                        <div className="mt-2 flex flex-col gap-1 border-t pt-2">
                          {item.items.map((line, idx) => (
                            <div
                              key={`${line.name}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <span>
                                {line.name} × {line.quantity}
                              </span>
                              <span className="text-muted-foreground tabular-nums">
                                {line.available_units !== null
                                  ? `Available units: ${line.available_units}`
                                  : 'Available units: unknown'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : null}

      <details className="rounded-lg border bg-muted/15 px-4 py-2.5 text-sm">
        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
          Workflow steps &amp; diagnostics ({data.steps.length})
        </summary>
        <div className="mt-3 flex flex-col gap-2 border-t pt-3">
          {data.steps.map((step, index) => {
            const stepBadge = getStepStatusBadge(step)
            const friendlyFailure = getFriendlyStepFailureMessage(step)
            return (
              <div key={step.step_id} className="rounded-md border bg-background p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">#{index + 1}</span>
                    <span className="font-medium">{getStepDisplayName(step.operation)}</span>
                    <Badge variant={stepBadge.variant} className={stepBadge.className}>
                      {stepBadge.label}
                    </Badge>
                  </div>
                  {step.duration_ms !== null ? (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                      <ClockIcon className="h-3.5 w-3.5" />
                      {step.duration_ms}ms
                    </span>
                  ) : null}
                </div>
                {friendlyFailure ? (
                  <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/5 p-2 text-xs text-muted-foreground">
                    {friendlyFailure}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </details>

      <details className="rounded-lg border bg-muted/15 px-4 py-2.5 text-sm">
        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
          Workflow notes &amp; scope
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-4 border-t pt-3 sm:grid-cols-2">
          <div>
            <div className="mb-1.5 text-xs font-medium">Summary</div>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              {data.explanation.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="mt-2 font-mono text-[11px] text-muted-foreground">
              Run ID: {data.workflow_run_id}
            </p>
          </div>
          <div>
            <div className="mb-1.5 text-xs font-medium">Limitations &amp; Disclosures</div>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              {data.limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>
      </details>
    </div>
  )
}
