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

function getStepStatusBadge(status: WorkflowStepResult['status']): {
  label: string
  variant: 'default' | 'secondary' | 'destructive' | 'outline'
  className?: string
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', variant: 'secondary' }
    case 'failed':
      return { label: 'Failed', variant: 'destructive' }
    case 'blocked':
      return {
        label: 'Blocked by dependency',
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
      return { label: 'Stock: in_stock', variant: 'secondary' }
    case 'insufficient_stock':
      return { label: 'Stock: insufficient_stock', variant: 'destructive' }
    case 'out_of_stock':
      return { label: 'Stock: out_of_stock', variant: 'destructive' }
    case 'unavailable':
      return { label: 'Stock: unavailable', variant: 'outline' }
    case 'unknown':
      return { label: 'Stock: unknown', variant: 'outline' }
  }
}

export function WorkflowResults({ data }: { data: WorkflowExecutionResponse }) {
  const plan = data.result
  const optionalFailedSteps = data.steps.filter((s) => s.status === 'failed')

  return (
    <>
      {data.status === 'partial' ? (
        <Alert>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Completed with partial enrichment</AlertTitle>
          <AlertDescription>
            The prioritized fulfillment plan was generated, but one or more optional enrichment steps could not complete
            {optionalFailedSteps.length > 0
              ? ` (${optionalFailedSteps.map((s) => `${s.operation}: ${s.error?.message ?? 'unavailable'}`).join('; ')})`
              : ''}
            . Missing data is marked as unknown rather than assumed available or zero.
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

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Workflow: Prioritized Fulfillment Plan</CardTitle>
              <CardDescription>
                Run ID: <span className="font-mono">{data.workflow_run_id}</span> · Period:{' '}
                {data.period.preset} ({data.period.timezone})
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant={getWorkflowStatusVariant(data.status)}>status: {data.status}</Badge>
              <Badge variant="outline">{data.workflow_type}</Badge>
              <Badge variant="outline">{data.currency}</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div>
            <div className="mb-2 text-sm font-medium">Execution Steps ({data.steps.length})</div>
            <div className="flex flex-col gap-2">
              {data.steps.map((step, index) => {
                const stepBadge = getStepStatusBadge(step.status)
                return (
                <div key={step.step_id} className="rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">#{index + 1}</Badge>
                      <span className="font-mono font-medium">{step.operation}</span>
                      <Badge variant={stepBadge.variant} className={stepBadge.className}>
                        {stepBadge.label}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      {step.depends_on.length > 0 ? (
                        <span>Depends on: {step.depends_on.join(', ')}</span>
                      ) : (
                        <span>Root step</span>
                      )}
                      {step.duration_ms !== null ? (
                        <span className="inline-flex items-center gap-1">
                          <ClockIcon className="h-3.5 w-3.5" />
                          {step.duration_ms}ms
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">{step.summary}</div>
                  {step.required_permissions.length > 0 ? (
                    <div className="mt-1 text-xs text-muted-foreground">
                      Required permissions: {step.required_permissions.join(', ')}
                    </div>
                  ) : null}
                  {step.error ? (
                    <div className="mt-2 rounded border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                      {step.error.code} (HTTP {step.error.status_code}): {step.error.message}
                    </div>
                  ) : null}
                </div>
                )
              })}
            </div>
          </div>

          {data.status !== 'failed' && plan ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium">
                  Prioritized Fulfillment Plan ({plan.total_orders_in_plan} order(s))
                </div>
                <Badge variant="outline">{plan.coverage.orders_scanned} scanned</Badge>
              </div>

              {plan.plan_items.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No unfulfilled orders matched the workflow threshold and period.
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {plan.plan_items.map((item) => {
                    const paymentBadge = getPaymentReadinessBadge(item.payment_readiness)
                    const stockBadge = getStockStatusBadge(item.stock_status)

                    return (
                      <div key={item.order_number} className="rounded-lg border p-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="default">Priority #{item.priority_rank}</Badge>
                              <span className="font-mono text-sm font-semibold">
                                {item.order_number}
                              </span>
                              <Badge variant={paymentBadge.variant}>{paymentBadge.label}</Badge>
                              <Badge variant={stockBadge.variant}>{stockBadge.label}</Badge>
                            </div>
                            <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                              <span>Created: {item.created_at}</span>
                              <span>Fulfillment: {item.fulfillment_status ?? 'unknown'}</span>
                            </div>
                          </div>

                          <div className="text-right text-sm font-semibold">
                            {formatMoney(item.total, item.currency)}
                          </div>
                        </div>

                        {item.items.length > 0 ? (
                          <div className="mt-3 flex flex-col gap-1 rounded-md border bg-muted/20 p-2.5 text-xs">
                            {item.items.map((line, idx) => (
                              <div
                                key={`${line.name}-${idx}`}
                                className="flex flex-wrap items-center justify-between gap-2"
                              >
                                <span>
                                  {line.name} × {line.quantity}
                                </span>
                                <span className="text-muted-foreground">
                                  {line.available_units !== null
                                    ? `Available units: ${line.available_units}`
                                    : 'Available units: unknown'}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Workflow Notes &amp; Limitations</CardTitle>
          <CardDescription>
            Auth mode: {data.authorization_context.spree_auth_mode} · Per-user RBAC:{' '}
            {data.authorization_context.per_user_rbac_propagated ? 'propagated' : 'not propagated'}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-2 text-sm font-medium">Summary</div>
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
              {data.explanation.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-2 text-sm font-medium">Limitations &amp; Disclosures</div>
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
              {data.limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </CardContent>
      </Card>
    </>
  )
}
