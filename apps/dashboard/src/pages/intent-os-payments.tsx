import { PageHeader } from '@spree/dashboard-core'
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  ResourceLayout,
  Skeleton,
} from '@spree/dashboard-ui'
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  CreditCardIcon,
} from '@spree/dashboard-ui/icons'
import { Navigate } from '@tanstack/react-router'
import {
  type InvestigatedOrderPayment,
  type OrderPaymentOutcome,
  type PaymentInvestigationResponse,
  type SanitizedPaymentAttempt,
} from '../hooks/use-intent-os-query'

export const PAYMENT_PROMPT_PLACEHOLDER =
  'e.g. Find orders with failed or retried payments this month'

export const PAYMENT_EXAMPLE_PROMPTS = [
  'Investigate order R1072.',
  'Find orders with failed or retried payments this month.',
  'Summarize payment outcomes this month.',
] as const

export type OutcomeFilter = 'all' | 'recovered' | 'unresolved_failed' | 'canceled_voided'

export interface IntentOsPaymentsViewProps {
  prompt: string
  onPromptChange?: (value: string) => void
  onSubmit?: () => void
  isPending: boolean
  errorMessage: string | null
  data: PaymentInvestigationResponse | null
  outcomeFilter?: OutcomeFilter
  onOutcomeFilterChange?: (filter: OutcomeFilter) => void
  expandedOrders?: string[]
  onToggleOrder?: (orderNumber: string) => void
}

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

function formatOutcomeLabel(outcome: OrderPaymentOutcome): string {
  switch (outcome) {
    case 'recovered':
      return 'Recovered payment'
    case 'unresolved_failed':
      return 'Unresolved failed'
    case 'canceled_voided':
      return 'Canceled / voided'
    case 'paid':
      return 'Paid'
    case 'pending_or_unpaid':
      return 'Pending / unpaid'
  }
}

function getOutcomeBadgeVariant(
  outcome: OrderPaymentOutcome
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (outcome) {
    case 'unresolved_failed':
      return 'destructive'
    case 'recovered':
    case 'paid':
      return 'secondary'
    case 'canceled_voided':
    case 'pending_or_unpaid':
      return 'outline'
  }
}

function getAttemptBadgeVariant(status: string): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'failed':
    case 'invalid':
      return 'destructive'
    case 'completed':
      return 'secondary'
    default:
      return 'outline'
  }
}

function formatModeLabel(mode: PaymentInvestigationResponse['mode']): string {
  switch (mode) {
    case 'order_lookup':
      return 'Order Lookup'
    case 'failed_or_retried_orders':
      return 'Failed & Retried Orders'
    case 'summary':
      return 'Payment Summary'
  }
}

function AttemptRow({ attempt }: { attempt: SanitizedPaymentAttempt }) {
  return (
    <div className="rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-medium">{attempt.payment_number}</span>
          <Badge variant={getAttemptBadgeVariant(attempt.status)}>{attempt.status}</Badge>
          {attempt.payment_method_name ? (
            <span className="text-xs text-muted-foreground">{attempt.payment_method_name}</span>
          ) : null}
          {attempt.card ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <CreditCardIcon className="h-3.5 w-3.5" />
              {attempt.card.brand} ****{attempt.card.last4}
            </span>
          ) : null}
        </div>
        <div className="text-right text-sm font-medium">
          {formatMoney(attempt.amount, attempt.currency)}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            (captured: {formatMoney(attempt.captured_amount, attempt.currency)})
          </span>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <ClockIcon className="h-3.5 w-3.5" />
          Created: {attempt.created_at}
        </span>
        {attempt.updated_at ? <span>Updated: {attempt.updated_at}</span> : null}
      </div>

      <div className="mt-2 rounded border border-dashed p-2 text-xs">
        {attempt.diagnostics.diagnostics_available ? (
          <div className="flex flex-wrap gap-3">
            {attempt.diagnostics.response_code ? (
              <span>
                Response code: <span className="font-mono">{attempt.diagnostics.response_code}</span>
              </span>
            ) : null}
            {attempt.diagnostics.avs_response ? (
              <span>
                AVS: <span className="font-mono">{attempt.diagnostics.avs_response}</span>
              </span>
            ) : null}
            {attempt.diagnostics.cvv_response_code ? (
              <span>
                CVV: <span className="font-mono">{attempt.diagnostics.cvv_response_code}</span>
              </span>
            ) : null}
            {attempt.diagnostics.cvv_response_message ? (
              <span>CVV message: {attempt.diagnostics.cvv_response_message}</span>
            ) : null}
          </div>
        ) : (
          <span className="text-muted-foreground">
            {attempt.diagnostics.note ?? 'No gateway diagnostic codes were recorded by Spree.'}
          </span>
        )}
      </div>
    </div>
  )
}

function OrderInvestigationRow({
  order,
  isExpanded,
  onToggle,
}: {
  order: InvestigatedOrderPayment
  isExpanded: boolean
  onToggle?: () => void
}) {
  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{order.order_number}</span>
            <Badge variant={getOutcomeBadgeVariant(order.outcome)}>
              {formatOutcomeLabel(order.outcome)}
            </Badge>
            <Badge variant="outline">order: {order.order_status}</Badge>
            {order.payment_status ? (
              <Badge variant="outline">payment: {order.payment_status}</Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>{order.attempts_count} attempt(s)</span>
            <span>Failed: {order.failed_attempts_count}</span>
            <span>Completed: {order.completed_attempts_count}</span>
            <span>Voided: {order.voided_attempts_count}</span>
            <span>Created: {order.created_at}</span>
            {order.canceled_at ? <span>Canceled: {order.canceled_at}</span> : null}
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-sm font-semibold">{formatMoney(order.total, order.currency)}</div>
            <div className="text-xs text-muted-foreground">
              Paid: {formatMoney(order.payment_total, order.currency)}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={isExpanded}
            onClick={onToggle}
          >
            {isExpanded ? (
              <>
                Hide attempts
                <ChevronUpIcon className="ml-1 h-4 w-4" />
              </>
            ) : (
              <>
                View attempts ({order.attempts_count})
                <ChevronDownIcon className="ml-1 h-4 w-4" />
              </>
            )}
          </Button>
        </div>
      </div>

      {isExpanded ? (
        <div className="border-t bg-muted/30 p-4">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Chronological Payment Attempts
          </div>
          {order.attempts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payment attempt records were returned for this order.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {order.attempts.map((attempt) => (
                <AttemptRow key={attempt.payment_number} attempt={attempt} />
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}

export interface PaymentInvestigationResultsProps {
  data: PaymentInvestigationResponse
  outcomeFilter?: OutcomeFilter
  onOutcomeFilterChange?: (filter: OutcomeFilter) => void
  expandedOrders?: string[]
  onToggleOrder?: (orderNumber: string) => void
}

export function PaymentInvestigationResults({
  data,
  outcomeFilter = 'all',
  onOutcomeFilterChange,
  expandedOrders = [],
  onToggleOrder,
}: PaymentInvestigationResultsProps) {
  const filteredOrders = data.orders.filter(
    (order) => outcomeFilter === 'all' || order.outcome === outcomeFilter
  )

  return (
    <>
      {data.coverage.truncated ? (
        <Alert>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Partial order coverage</AlertTitle>
          <AlertDescription>
            {data.coverage.coverage_warning ??
              `Scanned ${data.coverage.orders_scanned} of up to ${data.coverage.maximum_orders} orders.`}
          </AlertDescription>
        </Alert>
      ) : null}

      {data.currency === 'MIXED' ? (
        <Alert>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>Multiple currencies detected</AlertTitle>
          <AlertDescription>
            Orders in this result span multiple currencies ({data.currencies_present.join(', ')}). Monetary totals are displayed per order in each order&apos;s native currency and are not aggregated across currencies.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{formatModeLabel(data.mode)}</CardTitle>
              <CardDescription>
                {data.period
                  ? `Period: ${data.period.start} to ${data.period.end} (${data.period.timezone})`
                  : 'Single-order payment attempt investigation'}
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              {data.period ? <Badge variant="secondary">{data.period.preset}</Badge> : null}
              <Badge variant="outline">{data.currency}</Badge>
              <Badge variant="outline">{data.coverage.orders_scanned} scanned</Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Orders Evaluated</div>
              <div className="text-xl font-semibold">{data.summary.orders_evaluated}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Unique Affected</div>
              <div className="text-xl font-semibold">{data.summary.unique_affected_orders}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Recovered Payments</div>
              <div className="text-xl font-semibold">{data.summary.recovered_orders_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Unresolved Failed</div>
              <div className="text-xl font-semibold">{data.summary.unresolved_failed_orders_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Canceled / Voided</div>
              <div className="text-xl font-semibold">{data.summary.canceled_voided_orders_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Payment Attempts</div>
              <div className="text-xl font-semibold">{data.summary.total_payment_attempts}</div>
              <div className="text-xs text-muted-foreground">
                {data.summary.completed_attempts_count} ok · {data.summary.failed_attempts_count} failed ·{' '}
                {data.summary.voided_attempts_count} void
              </div>
            </div>
          </div>

          {data.mode === 'summary' ? (
            <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              Summary mode aggregates payment outcomes across {data.summary.orders_evaluated} evaluated order(s). Ask for &quot;orders with failed or retried payments&quot; or an order number (e.g. R1072) to inspect individual payment attempts.
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium">
                  Investigated Orders ({filteredOrders.length})
                </div>
                {data.orders.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        ['all', 'All'],
                        ['recovered', 'Recovered'],
                        ['unresolved_failed', 'Unresolved Failed'],
                        ['canceled_voided', 'Canceled / Voided'],
                      ] as const
                    ).map(([key, label]) => (
                      <Button
                        key={key}
                        type="button"
                        size="sm"
                        variant={outcomeFilter === key ? 'default' : 'outline'}
                        onClick={() => onOutcomeFilterChange?.(key)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>

              {filteredOrders.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No matching orders with failed, retried, or voided payments were found for this filter and period.
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {filteredOrders.map((order) => (
                    <OrderInvestigationRow
                      key={order.order_number}
                      order={order}
                      isExpanded={expandedOrders.includes(order.order_number)}
                      onToggle={() => onToggleOrder?.(order.order_number)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Investigation Notes &amp; Limitations</CardTitle>
          <CardDescription>
            Auth mode: {data.authorization_context.spree_auth_mode} · Per-user RBAC:{' '}
            {data.authorization_context.per_user_rbac_propagated ? 'propagated' : 'not propagated'}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-2 text-sm font-medium">Findings</div>
            <ul className="list-disc space-y-1 pl-4 text-sm text-muted-foreground">
              {data.explanation.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <div>
            <div className="mb-2 text-sm font-medium">Scope &amp; Limitations</div>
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

export function IntentOsPaymentsView({
  prompt,
  onPromptChange,
  onSubmit,
  isPending,
  errorMessage,
  data,
  outcomeFilter = 'all',
  onOutcomeFilterChange,
  expandedOrders = [],
  onToggleOrder,
}: IntentOsPaymentsViewProps) {
  const isSubmitDisabled = isPending || prompt.trim().length === 0

  return (
    <ResourceLayout
      header={
        <PageHeader
          title="IntentOS — Payment Investigation"
          subtitle="Investigate order payment attempts, retries, failures, and voided outcomes in read-only mode."
        />
      }
      main={
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Investigate Payments</CardTitle>
              <CardDescription>
                Ask about a specific order, failed or retried payments, or payment outcome summaries. Read-only via Spree Admin API v3.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <form
                className="flex flex-col gap-3 sm:flex-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  onSubmit?.()
                }}
              >
                <Input
                  aria-label="Payment investigation prompt"
                  value={prompt}
                  onChange={(e) => onPromptChange?.(e.target.value)}
                  placeholder={PAYMENT_PROMPT_PLACEHOLDER}
                  disabled={isPending}
                  className="flex-1"
                />
                <Button type="submit" disabled={isSubmitDisabled}>
                  {isPending ? 'Investigating...' : 'Investigate'}
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">Examples:</span>
                {PAYMENT_EXAMPLE_PROMPTS.map((example) => (
                  <Button
                    key={example}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isPending}
                    onClick={() => onPromptChange?.(example)}
                  >
                    {example}
                  </Button>
                ))}
              </div>
            </CardContent>
          </Card>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertTitle>Unable to investigate payments</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          {isPending ? (
            <Card>
              <CardHeader>
                <CardTitle>Investigating payment history...</CardTitle>
                <CardDescription>Querying order and payment attempt records from Spree Admin API.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </CardContent>
            </Card>
          ) : null}

          {!isPending && !data && !errorMessage ? (
            <Card>
              <CardHeader>
                <CardTitle>Ready to investigate payments</CardTitle>
                <CardDescription>
                  Enter a payment investigation question above or select an example prompt to inspect order payment outcomes.
                </CardDescription>
              </CardHeader>
            </Card>
          ) : null}

          {!isPending && data ? (
            <PaymentInvestigationResults
              data={data}
              outcomeFilter={outcomeFilter}
              onOutcomeFilterChange={onOutcomeFilterChange}
              expandedOrders={expandedOrders}
              onToggleOrder={onToggleOrder}
            />
          ) : null}
        </div>
      }
    />
  )
}

export function IntentOsPaymentsPage() {
  return <Navigate to={'/intent-os' as never} replace />
}
