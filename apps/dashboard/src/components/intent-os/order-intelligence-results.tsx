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
  type OrderIntelligenceResponse,
  type SanitizedOrderDetail,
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

function formatOrderModeTitle(data: OrderIntelligenceResponse): string {
  switch (data.mode) {
    case 'order_lookup':
      return 'Order Details'
    case 'filter_orders':
      return `Filtered Orders (${data.filter ?? 'all'})`
    case 'order_summary':
      return 'Order Activity Summary'
  }
}

function getOrderStatusVariant(
  status: string
): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'canceled') return 'destructive'
  if (status === 'placed') return 'secondary'
  return 'outline'
}

function getFulfillmentVariant(
  status: string | null
): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'delivered') return 'secondary'
  if (status === 'canceled') return 'destructive'
  return 'outline'
}

function OrderDetailCard({ order }: { order: SanitizedOrderDetail }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{order.order_number}</span>
            <Badge variant={getOrderStatusVariant(order.order_status)}>
              order: {order.order_status}
            </Badge>
            <Badge variant={getFulfillmentVariant(order.fulfillment_status)}>
              fulfillment: {order.fulfillment_status ?? 'unknown'}
            </Badge>
            {order.payment_status ? (
              <Badge variant="outline">payment: {order.payment_status}</Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <ClockIcon className="h-3.5 w-3.5" />
              Created: {order.created_at}
            </span>
            {order.completed_at ? <span>Completed: {order.completed_at}</span> : null}
            {order.canceled_at ? <span>Canceled: {order.canceled_at}</span> : null}
            {order.cancel_reason_name ? <span>Reason: {order.cancel_reason_name}</span> : null}
          </div>
        </div>

        <div className="text-right">
          <div className="text-sm font-semibold">{formatMoney(order.total, order.currency)}</div>
          <div className="text-xs text-muted-foreground">
            {order.total_quantity} unit(s) · {order.fulfillments.length} fulfillment(s)
          </div>
        </div>
      </div>

      {order.items.length > 0 ? (
        <div className="mt-3 rounded-md border bg-muted/20 p-3">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Line Items ({order.items.length})
          </div>
          <div className="flex flex-col gap-1.5 text-sm">
            {order.items.map((item, idx) => (
              <div key={`${item.name}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {item.name} <span className="text-muted-foreground">× {item.quantity}</span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {formatMoney(item.unit_price, item.currency)} each ·{' '}
                  <span className="font-medium text-foreground">
                    {formatMoney(item.total, item.currency)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {order.fulfillments.length > 0 ? (
        <div className="mt-3 rounded-md border bg-muted/20 p-3">
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Fulfillments ({order.fulfillments.length})
          </div>
          <div className="flex flex-col gap-2 text-xs">
            {order.fulfillments.map((fulfillment) => (
              <div
                key={fulfillment.number}
                className="flex flex-wrap items-center justify-between gap-2 rounded border bg-background p-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{fulfillment.number}</span>
                  <Badge variant={getFulfillmentVariant(fulfillment.status)}>
                    {fulfillment.status}
                  </Badge>
                  {fulfillment.fulfillment_type ? (
                    <span className="text-muted-foreground">{fulfillment.fulfillment_type}</span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                  {fulfillment.fulfilled_at ? <span>Fulfilled: {fulfillment.fulfilled_at}</span> : null}
                  {fulfillment.delivered_at ? <span>Delivered: {fulfillment.delivered_at}</span> : null}
                  {fulfillment.tracking ? (
                    <span>
                      Tracking: <span className="font-mono text-foreground">{fulfillment.tracking}</span>
                    </span>
                  ) : (
                    <span>No tracking number</span>
                  )}
                  {fulfillment.tracking_url ? (
                    <a
                      href={fulfillment.tracking_url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      Track
                    </a>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function OrderIntelligenceResults({ data }: { data: OrderIntelligenceResponse }) {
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
            Orders span multiple currencies ({data.currencies_present.join(', ')}). Totals are shown separately per currency and are never aggregated across currencies.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{formatOrderModeTitle(data)}</CardTitle>
              <CardDescription>
                {data.period
                  ? `Period: ${data.period.start} to ${data.period.end} (${data.period.timezone})`
                  : 'Single-order lifecycle, line items, and fulfillment inspection'}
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
              <div className="text-xs text-muted-foreground">Unfulfilled</div>
              <div className="text-xl font-semibold">{data.summary.unfulfilled_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Fulfilled</div>
              <div className="text-xl font-semibold">
                {data.summary.counts_by_fulfillment_status['fulfilled'] ?? 0}
              </div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Delivered</div>
              <div className="text-xl font-semibold">{data.summary.delivered_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Canceled</div>
              <div className="text-xl font-semibold">{data.summary.canceled_count}</div>
            </div>
            <div className="rounded-lg border p-3">
              <div className="text-xs text-muted-foreground">Multi-Shipment</div>
              <div className="text-xl font-semibold">{data.summary.multi_shipment_count}</div>
            </div>
          </div>

          {data.summary.totals_by_currency.length > 0 ? (
            <div className="flex flex-wrap gap-3">
              {data.summary.totals_by_currency.map((entry) => (
                <div key={entry.currency} className="rounded-lg border px-3 py-2 text-sm">
                  <span className="font-medium">{entry.currency}:</span>{' '}
                  {formatMoney(entry.total_amount, entry.currency)}{' '}
                  <span className="text-xs text-muted-foreground">({entry.order_count} orders)</span>
                </div>
              ))}
            </div>
          ) : null}

          {data.mode === 'order_summary' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-lg border p-3">
                <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  By Order Status
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(data.summary.counts_by_status).map(([status, count]) => (
                    <Badge key={status} variant={getOrderStatusVariant(status)}>
                      {status}: {count}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  By Fulfillment Status
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.entries(data.summary.counts_by_fulfillment_status).map(([status, count]) => (
                    <Badge key={status} variant={getFulfillmentVariant(status)}>
                      {status}: {count}
                    </Badge>
                  ))}
                </div>
              </div>
            </div>
          ) : data.orders.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              No matching orders were found for this filter and period.
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {data.orders.map((order) => (
                <OrderDetailCard key={order.order_number} order={order} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Order Intelligence Notes &amp; Limitations</CardTitle>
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
