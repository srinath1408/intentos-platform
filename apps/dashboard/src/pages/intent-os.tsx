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
import { useState } from 'react'
import { OrderIntelligenceResults } from '../components/intent-os/order-intelligence-results'
import {
  formatIntentOsError,
  type IntentOSResponse,
  useIntentOsQuery,
  validateIntentPrompt,
} from '../hooks/use-intent-os-query'
import { type OutcomeFilter, PaymentInvestigationResults } from './intent-os-payments'

export const INTENT_PROMPT_PLACEHOLDER =
  'e.g. Compare the three best-selling products this month by revenue and units sold'

export const INTENT_EXAMPLE_PROMPTS = [
  'Compare the three best-selling products this month.',
  'Investigate order R1072.',
  'Find orders with failed or retried payments this month.',
  'Show me order R1072.',
  'Find orders placed this month that are still unfulfilled.',
  "Summarize this month's order activity.",
] as const

export interface IntentOsViewProps {
  prompt: string
  onPromptChange?: (value: string) => void
  onSubmit?: () => void
  isPending: boolean
  errorMessage: string | null
  data: IntentOSResponse | null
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

export function IntentOsView({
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
}: IntentOsViewProps) {
  const isSubmitDisabled = isPending || prompt.trim().length === 0

  return (
    <ResourceLayout
      header={
        <PageHeader
          title="IntentOS"
          subtitle="Ask natural-language questions about product performance, payment outcomes and failures, or orders and fulfillment."
        />
      }
      main={
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Ask IntentOS</CardTitle>
              <CardDescription>
                Enter a question about product performance, payment outcomes and failures, or orders and fulfillment. Results are computed deterministically from Spree data.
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
                  aria-label="IntentOS prompt"
                  value={prompt}
                  onChange={(e) => onPromptChange?.(e.target.value)}
                  placeholder={INTENT_PROMPT_PLACEHOLDER}
                  disabled={isPending}
                  className="flex-1"
                />
                <Button type="submit" disabled={isSubmitDisabled}>
                  {isPending ? 'Analyzing...' : 'Run Query'}
                </Button>
              </form>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">Examples:</span>
                {INTENT_EXAMPLE_PROMPTS.map((example) => (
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
              <AlertTitle>Unable to run query</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}

          {isPending ? (
            <Card>
              <CardHeader>
                <CardTitle>Analyzing your query...</CardTitle>
                <CardDescription>Fetching verified store, reporting, or payment data from Spree.</CardDescription>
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
                <CardTitle>Ready for your question</CardTitle>
                <CardDescription>
                  Enter a question above about product performance, payment outcomes and failures, or orders and fulfillment to view verified Spree insights.
                </CardDescription>
              </CardHeader>
            </Card>
          ) : null}

          {!isPending && data && data.intent === 'compare_top_products' ? (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle>Top Ranked Products</CardTitle>
                      <CardDescription>
                        Period: {data.period.start} to {data.period.end} ({data.period.timezone})
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Badge variant="secondary">{data.period.preset}</Badge>
                      <Badge variant="outline">{data.currency}</Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-6">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="rounded-lg border p-3">
                      <div className="text-muted-foreground text-xs">Total Net Revenue</div>
                      <div className="mt-1 text-lg font-semibold">
                        {formatMoney(data.totals.net_revenue, data.currency)}
                      </div>
                    </div>
                    <div className="rounded-lg border p-3">
                      <div className="text-muted-foreground text-xs">Total Gross Revenue</div>
                      <div className="mt-1 text-lg font-semibold">
                        {formatMoney(data.totals.gross_revenue, data.currency)}
                      </div>
                    </div>
                    <div className="rounded-lg border p-3">
                      <div className="text-muted-foreground text-xs">Total Units Sold</div>
                      <div className="mt-1 text-lg font-semibold">
                        {data.totals.units_sold} ({data.totals.products_with_sales} products)
                      </div>
                    </div>
                  </div>

                  {data.products.length === 0 ? (
                    <Alert>
                      <AlertTitle>No qualifying sales found</AlertTitle>
                      <AlertDescription>
                        No completed, non-canceled orders matched this period in {data.currency}.
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {data.products.map((product) => (
                        <div
                          key={product.product_id}
                          className="flex flex-col justify-between gap-4 rounded-lg border p-4 sm:flex-row sm:items-center"
                        >
                          <div className="flex items-center gap-3">
                            <Badge variant="default">#{product.rank}</Badge>
                            {product.thumbnail_url ? (
                              <img
                                src={product.thumbnail_url}
                                alt={product.name}
                                className="size-12 rounded-md border object-cover"
                              />
                            ) : null}
                            <div>
                              <div className="font-medium">{product.name}</div>
                              <div className="text-muted-foreground text-sm">
                                Current Price: {product.retail_price.display ?? 'N/A'}
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-4 text-sm sm:text-right">
                            <div>
                              <div className="text-muted-foreground text-xs">Units Sold</div>
                              <div className="font-medium">{product.units_sold}</div>
                            </div>
                            <div>
                              <div className="text-muted-foreground text-xs">Net Revenue</div>
                              <div className="font-medium">
                                {product.net_revenue.display ?? formatMoney(product.net_revenue.amount, data.currency)}
                              </div>
                            </div>
                            <div>
                              <div className="text-muted-foreground text-xs">Score</div>
                              <div className="font-semibold">{product.score.toFixed(2)}%</div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Methodology &amp; Explanatory Metadata</CardTitle>
                  <CardDescription>
                    Ranking method: {data.ranking.method} (Revenue {data.ranking.revenue_weight * 100}% / Units{' '}
                    {data.ranking.units_weight * 100}%)
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4 text-sm">
                  <div>
                    <div className="mb-1 font-medium">How ranking was calculated</div>
                    <ul className="text-muted-foreground list-disc space-y-1 pl-5">
                      {data.explanation.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>

                  {data.limitations.length > 0 ? (
                    <div>
                      <div className="mb-1 font-medium">Limitations &amp; disclosures</div>
                      <ul className="text-muted-foreground list-disc space-y-1 pl-5">
                        {data.limitations.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Badge variant="outline">Auth: {data.authorization_context.spree_auth_mode}</Badge>
                    <Badge variant="outline">
                      Per-user RBAC: {data.authorization_context.per_user_rbac_propagated ? 'Enforced' : 'Service'}
                    </Badge>
                  </div>
                </CardContent>
              </Card>
            </>
          ) : null}

          {!isPending && data && data.intent === 'investigate_payments' ? (
            <PaymentInvestigationResults
              data={data}
              outcomeFilter={outcomeFilter}
              onOutcomeFilterChange={onOutcomeFilterChange}
              expandedOrders={expandedOrders}
              onToggleOrder={onToggleOrder}
            />
          ) : null}

          {!isPending && data && data.intent === 'investigate_orders' ? (
            <OrderIntelligenceResults data={data} />
          ) : null}
        </div>
      }
    />
  )
}

export function IntentOsPage() {
  const [prompt, setPrompt] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all')
  const [expandedOrders, setExpandedOrders] = useState<string[]>([])
  const mutation = useIntentOsQuery()

  function handleSubmit() {
    const validation = validateIntentPrompt(prompt)
    if (validation) {
      setValidationError(validation)
      return
    }
    setValidationError(null)
    mutation.mutate(prompt, {
      onSuccess: (response) => {
        if (response.intent === 'investigate_payments') {
          setOutcomeFilter('all')
          if (response.mode === 'order_lookup' && response.orders.length === 1 && response.orders[0]) {
            setExpandedOrders([response.orders[0].order_number])
          } else {
            setExpandedOrders([])
          }
        }
      },
    })
  }

  function handleToggleOrder(orderNumber: string) {
    setExpandedOrders((prev) =>
      prev.includes(orderNumber) ? prev.filter((item) => item !== orderNumber) : [...prev, orderNumber]
    )
  }

  const apiError = mutation.error ? formatIntentOsError(mutation.error, 'general') : null

  return (
    <IntentOsView
      prompt={prompt}
      onPromptChange={(value) => {
        setPrompt(value)
        if (validationError) setValidationError(null)
      }}
      onSubmit={handleSubmit}
      isPending={mutation.isPending}
      errorMessage={validationError ?? apiError}
      data={mutation.data ?? null}
      outcomeFilter={outcomeFilter}
      onOutcomeFilterChange={setOutcomeFilter}
      expandedOrders={expandedOrders}
      onToggleOrder={handleToggleOrder}
    />
  )
}
