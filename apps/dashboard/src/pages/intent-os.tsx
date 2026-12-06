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
import { SparklesIcon } from '@spree/dashboard-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { ActionExecutionCard, ActionPreviewCard } from '../components/intent-os/action-preview-card'
import { FailedQueryCard } from '../components/intent-os/failed-query-card'
import { OrderIntelligenceResults } from '../components/intent-os/order-intelligence-results'
import {
  formatReportCutoffTimestamp,
  formatReportingPeriodRange,
  formatReportingPreset,
  getProductRankingSummary,
} from '../components/intent-os/product-methodology'
import { WorkflowResults } from '../components/intent-os/workflow-results'
import {
  type ActionExecutionResponse,
  type ClarificationRequiredResponse,
  classifyIntentOsQueryError,
  type ConversationMessageRecord,
  type ConversationSummary,
  fetchIntentOsConversationMessages,
  fetchIntentOsConversations,
  formatIntentOsError,
  type IntentOSResponse,
  type InvestigationTrack,
  type ProductIntelligenceResponse,
  useCancelIntentOsAction,
  useConfirmIntentOsAction,
  useIntentOsQuery,
  validateIntentPrompt,
} from '../hooks/use-intent-os-query'
import { type OutcomeFilter, PaymentInvestigationResults } from './intent-os-payments'

export const INTENT_PROMPT_PLACEHOLDER =
  'Ask about products, orders, payments, or fulfillment... (Shift+Enter for new line)'

export function getTrackPlaceholder(track: InvestigationTrack): string {
  switch (track) {
    case 'products':
      return 'e.g., Compare top 3 products this month by revenue and units sold... (Shift+Enter for new line)'
    case 'orders':
      return "e.g., Summarize this month's order activity or look up order R1072... (Shift+Enter for new line)"
    case 'payments':
      return 'e.g., Show failed or retried payments this month or inspect order R1072... (Shift+Enter for new line)'
    case 'fulfillment':
      return 'e.g., Show orders awaiting shipment or create a prioritized fulfillment plan... (Shift+Enter for new line)'
    case 'auto':
    default:
      return INTENT_PROMPT_PLACEHOLDER
  }
}

export const INVESTIGATION_TRACK_OPTIONS: Array<{
  value: InvestigationTrack
  label: string
}> = [
  { value: 'auto', label: 'Auto' },
  { value: 'products', label: 'Products' },
  { value: 'orders', label: 'Orders' },
  { value: 'payments', label: 'Payments' },
  { value: 'fulfillment', label: 'Fulfillment' },
]

const WELCOME_SUGGESTIONS = [
  {
    id: 'product-insights',
    title: 'Product Insights',
    description: 'Discover your best-selling products.',
    prompt: 'Discover your best-selling products',
    dotClass: 'bg-sky-400',
  },
  {
    id: 'order-operations',
    title: 'Order Operations',
    description: 'Find orders waiting for fulfilment.',
    prompt: 'Find orders waiting for fulfilment',
    dotClass: 'bg-indigo-400',
  },
  {
    id: 'payment-insights',
    title: 'Payment Insights',
    description: 'Investigate failed and recovered payments.',
    prompt: 'Investigate failed and recovered payments',
    dotClass: 'bg-amber-400',
  },
  {
    id: 'fulfilment-planning',
    title: 'Fulfilment Planning',
    description: 'Build a prioritized fulfilment plan.',
    prompt: 'Build a prioritized fulfilment plan',
    dotClass: 'bg-emerald-400',
  },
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
  activeContextId?: string | null
  messages?: ConversationMessageRecord[]
  conversations?: ConversationSummary[]
  isLoadingConversations?: boolean
  conversationsError?: string | null
  hasOlderMessages?: boolean
  isLoadingOlderMessages?: boolean
  isHistoryOpen?: boolean
  historyMode?: 'recent' | 'all'
  hasMoreConversations?: boolean
  isLoadingMoreConversations?: boolean
  showScrollToLatest?: boolean
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  onScrollMessages?: () => void
  onScrollToLatest?: () => void
  onToggleHistory?: () => void
  onCloseHistory?: () => void
  onViewAllConversations?: () => void
  onBackToRecentConversations?: () => void
  onLoadMoreConversations?: () => void
  onNewConversation?: () => void
  onCloseConversation?: () => void
  onRetryConversations?: () => void
  onSelectConversation?: (contextId: string) => void
  onLoadOlderMessages?: () => void
  onSelectSuggestedPrompt?: (
    suggestedPrompt: string,
    replaceFailedAssistantId?: string,
    targetTrack?: InvestigationTrack
  ) => void
  confirmingActionIds?: string[]
  cancellingActionIds?: string[]
  busyActionIds?: string[]
  resolvedActionStatuses?: Record<string, ActionExecutionResponse['status']>
  onConfirmAction?: (actionId: string, payloadHash: string) => void
  onCancelAction?: (actionId: string) => void
  onEditAndRetry?: (originalPrompt: string, assistantMessageId?: string) => void
  onRetryDraft?: () => void
  canRetryDraft?: boolean
  selectedTrack?: InvestigationTrack
  onTrackChange?: (track: InvestigationTrack) => void
  composerRef?: React.RefObject<HTMLTextAreaElement | null>
}

export function replaceRetriedFailedPair(
  prev: ConversationMessageRecord[],
  retryingAssistantMessageId: string | null
): ConversationMessageRecord[] {
  if (!retryingAssistantMessageId) return prev
  const assistantIdx = prev.findIndex((m) => m.message_id === retryingAssistantMessageId)
  if (assistantIdx === -1) return prev
  const userIdx =
    assistantIdx > 0 && prev[assistantIdx - 1]?.role === 'user' ? assistantIdx - 1 : -1
  return prev.filter((_, idx) => idx !== assistantIdx && idx !== userIdx)
}

export function mergePersistedAndFailedMessages(
  persisted: ConversationMessageRecord[],
  failed: ConversationMessageRecord[]
): ConversationMessageRecord[] {
  if (failed.length === 0) return persisted
  const existingIds = new Set(persisted.map((m) => m.message_id))
  const uniqueFailed = failed.filter((m) => !existingIds.has(m.message_id))
  return [...persisted, ...uniqueFailed]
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

function formatSubjectLabel(subject: string | null): string | null {
  switch (subject) {
    case 'compare_top_products':
      return 'Products'
    case 'investigate_orders':
      return 'Orders'
    case 'investigate_payments':
      return 'Payments'
    case 'execute_workflow':
      return 'Workflow'
    default:
      return null
  }
}

function formatRelativeTime(isoString: string): string {
  const ts = Date.parse(isoString)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return 'Just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 48) return `${diffHr}h ago`
  return `${Math.floor(diffHr / 24)}d ago`
}

function toBusinessFriendlyQueryError(message: string | null | undefined): string | null {
  if (!message) return null
  if (message.includes('No capturable payment was found on this order')) {
    return 'This order has already been paid or has no authorized payment available to capture.'
  }
  if (message.includes('No unshipped fulfillment was found on this order')) {
    return 'This order has no pending items left to ship.'
  }
  if (message.includes('No completed/captured payment was found to refund on this order')) {
    return 'There is no captured payment on this order available to refund.'
  }
  if (message.includes('does not have a completed payment')) {
    return 'Payment has not been received for this order yet, so it cannot be shipped.'
  }
  return message
}

function inferTrackFromClarificationOption(
  missingFields: string[],
  label: string
): InvestigationTrack | undefined {
  if (!missingFields.includes('investigation_track') || !label.startsWith('Switch to ')) {
    return undefined
  }
  const target = label.slice('Switch to '.length).trim().toLowerCase()
  if (target === 'products' || target === 'orders' || target === 'payments' || target === 'fulfillment') {
    return target
  }
  return undefined
}

function ClarificationResults({
  data,
  onSelectPrompt,
}: {
  data: ClarificationRequiredResponse
  onSelectPrompt?: (prompt: string, targetTrack?: InvestigationTrack) => void
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Clarification Needed</CardTitle>
          <Badge variant="outline">Clarification</Badge>
        </div>
        <CardDescription>{data.question}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {data.possible_interpretations.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {data.possible_interpretations.map((interp) => {
              const targetTrack = inferTrackFromClarificationOption(data.missing_fields, interp.label)
              return (
                <button
                  key={interp.label}
                  type="button"
                  onClick={() => onSelectPrompt?.(interp.example_prompt, targetTrack)}
                  className="rounded-md border p-3 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <div className="font-medium">{interp.label}</div>
                  <div className="text-muted-foreground text-xs">{interp.description}</div>
                </button>
              )
            })}
          </div>
        ) : null}

        {data.suggested_prompts.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">Try:</span>
            {data.suggested_prompts.map((suggested) => (
              <Button
                key={suggested}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onSelectPrompt?.(suggested)}
              >
                {suggested}
              </Button>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

function ProductComparisonResults({ data }: { data: ProductIntelligenceResponse }) {
  const periodRange = formatReportingPeriodRange(
    data.period.start,
    data.period.end,
    data.period.timezone
  )
  const reportGenerated = formatReportCutoffTimestamp(data.period.end, data.period.timezone)
  const presetLabel = formatReportingPreset(data.period.preset)
  const topProduct = data.products[0]
  const usesWeightedScore =
    data.ranking.sort_by === 'weighted_score' ||
    (!data.ranking.sort_by && data.ranking.method === 'weighted_normalized_score')

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-3">
        <div>
          <h3 className="text-base font-semibold tracking-tight">Top Ranked Products</h3>
          <p className="text-xs text-muted-foreground">
            Reporting period: {periodRange} ({presetLabel}) · {data.currency}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">Report generated: {reportGenerated}</p>
      </div>

      {data.products.length === 0 ? (
        <Alert>
          <AlertTitle>No qualifying sales found</AlertTitle>
          <AlertDescription>
            No completed, non-canceled orders matched this period in {data.currency}.
          </AlertDescription>
        </Alert>
      ) : (
        <div className="divide-y rounded-lg border bg-card">
          {data.products.map((product) => (
            <div
              key={product.product_id}
              className="flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-semibold text-primary">
                  #{product.rank}
                </span>
                {product.thumbnail_url ? (
                  <img
                    src={product.thumbnail_url}
                    alt={product.name}
                    className="size-10 shrink-0 rounded-md border object-cover"
                  />
                ) : null}
                <div className="min-w-0">
                  <div className="truncate font-medium">{product.name}</div>
                  <div className="text-xs text-muted-foreground">
                    Price: {product.retail_price.display ?? 'N/A'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-5 text-sm tabular-nums sm:text-right">
                <div>
                  <div className="text-xs text-muted-foreground">Units Sold</div>
                  <div className="font-semibold">{product.units_sold}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Net Revenue</div>
                  <div className="font-semibold">
                    {product.net_revenue.display ?? formatMoney(product.net_revenue.amount, data.currency)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Score</div>
                  <div className="font-semibold">{product.score.toFixed(2)}%</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 divide-y rounded-lg border bg-muted/20 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="px-4 py-3">
          <div className="text-xs text-muted-foreground">Total Net Revenue</div>
          <div className="mt-0.5 text-base font-semibold tabular-nums">
            {formatMoney(data.totals.net_revenue, data.currency)}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-muted-foreground">Total Gross Revenue</div>
          <div className="mt-0.5 text-base font-semibold tabular-nums">
            {formatMoney(data.totals.gross_revenue, data.currency)}
          </div>
        </div>
        <div className="px-4 py-3">
          <div className="text-xs text-muted-foreground">Total Units Sold</div>
          <div className="mt-0.5 text-base font-semibold tabular-nums">
            {data.totals.units_sold} ({data.totals.products_with_sales} products)
          </div>
        </div>
      </div>

      <details className="rounded-lg border bg-muted/15 px-4 py-2.5 text-sm">
        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
          Methodology &amp; scope details
        </summary>
        <div className="mt-3 flex flex-col gap-4 border-t pt-3 text-xs text-muted-foreground">
          <div className="space-y-1">
            <p>Reporting period: {periodRange}</p>
            <p>Report generated: {reportGenerated}</p>
          </div>

          {usesWeightedScore ? (
            <div className="space-y-1.5">
              <div className="font-medium text-foreground">How the performance score works</div>
              <p>Each product receives a score based on two equally weighted factors:</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Revenue contribution (50%): How much of the total sales revenue came from this
                  product.
                </li>
                <li>
                  Units sold (50%): How much of the total quantity sold came from this product.
                </li>
              </ul>
              <p>
                Both factors are combined into one performance score. Products with higher scores
                performed better across these two measures.
              </p>
              <p>The score measures sales performance, not profit margin or product quality.</p>
              {topProduct ? (
                <p>
                  For example, a score of {topProduct.score.toFixed(2)}% represents{' '}
                  {topProduct.name}&apos;s weighted contribution across revenue and units sold.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <div className="font-medium text-foreground">How results are calculated</div>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                Sales are calculated from completed, non-cancelled orders and grouped by product.
              </li>
              <li>
                Incomplete carts, cancelled orders, and failed payment attempts are excluded without
                double-counting payment retries.
              </li>
              <li>{getProductRankingSummary(data)}</li>
            </ul>
          </div>

          <div className="space-y-1.5">
            <div className="font-medium text-foreground">Refunds &amp; returns</div>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                Completed refunds are deducted from net revenue. Unrefunded returns do not reduce
                units sold or net revenue.
              </li>
            </ul>
          </div>
        </div>
      </details>
    </div>
  )
}

function StructuredResponseView({
  response,
  outcomeFilter,
  onOutcomeFilterChange,
  expandedOrders,
  onToggleOrder,
  onSelectSuggestedPrompt,
  confirmingActionIds = [],
  cancellingActionIds = [],
  busyActionIds = [],
  resolvedActionStatuses = {},
  onConfirmAction,
  onCancelAction,
  onEditAndRetry,
  isPending = false,
  assistantMessageId,
}: {
  response: IntentOSResponse
  outcomeFilter: OutcomeFilter
  onOutcomeFilterChange?: (filter: OutcomeFilter) => void
  expandedOrders: string[]
  onToggleOrder?: (orderNumber: string) => void
  onSelectSuggestedPrompt?: (
    prompt: string,
    replaceFailedAssistantId?: string,
    targetTrack?: InvestigationTrack
  ) => void
  confirmingActionIds?: string[]
  cancellingActionIds?: string[]
  busyActionIds?: string[]
  resolvedActionStatuses?: Record<string, ActionExecutionResponse['status']>
  onConfirmAction?: (actionId: string, payloadHash: string) => void
  onCancelAction?: (actionId: string) => void
  onEditAndRetry?: (originalPrompt: string, assistantMessageId?: string) => void
  isPending?: boolean
  assistantMessageId?: string
}) {
  if (response.intent === 'clarification_required') {
    return (
      <ClarificationResults
        data={response}
        onSelectPrompt={(suggested, targetTrack) =>
          onSelectSuggestedPrompt?.(suggested, undefined, targetTrack)
        }
      />
    )
  }
  if (response.intent === 'failed_query') {
    return (
      <FailedQueryCard
        data={response}
        isDisabled={isPending}
        onSelectSuggestion={
          onSelectSuggestedPrompt
            ? (suggested) => onSelectSuggestedPrompt(suggested, assistantMessageId)
            : undefined
        }
        onEditAndRetry={
          onEditAndRetry
            ? (orig) => onEditAndRetry(orig, assistantMessageId)
            : undefined
        }
      />
    )
  }
  if (response.intent === 'action_preview') {
    return (
      <ActionPreviewCard
        data={response}
        isConfirming={confirmingActionIds.includes(response.action_id)}
        isCancelling={cancellingActionIds.includes(response.action_id)}
        isBusy={busyActionIds.includes(response.action_id)}
        resolvedStatus={resolvedActionStatuses[response.action_id] ?? null}
        onConfirm={onConfirmAction}
        onCancel={onCancelAction}
      />
    )
  }
  if (response.intent === 'action_execution') {
    return <ActionExecutionCard data={response} />
  }
  if (response.intent === 'investigate_payments') {
    return (
      <PaymentInvestigationResults
        data={response}
        outcomeFilter={outcomeFilter}
        onOutcomeFilterChange={onOutcomeFilterChange}
        expandedOrders={expandedOrders}
        onToggleOrder={onToggleOrder}
      />
    )
  }
  if (response.intent === 'investigate_orders') {
    return <OrderIntelligenceResults data={response} />
  }
  if (response.intent === 'execute_workflow') {
    return <WorkflowResults data={response} />
  }
  return <ProductComparisonResults data={response} />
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
  activeContextId = null,
  messages = [],
  conversations = [],
  isLoadingConversations = false,
  conversationsError = null,
  hasOlderMessages = false,
  isLoadingOlderMessages = false,
  isHistoryOpen = false,
  historyMode = 'recent',
  hasMoreConversations = false,
  isLoadingMoreConversations = false,
  showScrollToLatest = false,
  scrollContainerRef,
  onScrollMessages,
  onScrollToLatest,
  onToggleHistory,
  onCloseHistory,
  onViewAllConversations,
  onBackToRecentConversations,
  onLoadMoreConversations,
  onNewConversation,
  onCloseConversation,
  onRetryConversations,
  onSelectConversation,
  onLoadOlderMessages,
  onSelectSuggestedPrompt,
  confirmingActionIds = [],
  cancellingActionIds = [],
  busyActionIds = [],
  resolvedActionStatuses = {},
  onConfirmAction,
  onCancelAction,
  onEditAndRetry,
  onRetryDraft,
  canRetryDraft = false,
  selectedTrack = 'auto',
  onTrackChange,
  composerRef,
}: IntentOsViewProps) {
  const isSubmitDisabled = isPending || prompt.trim().length === 0
  const displayedConversations = historyMode === 'recent' ? conversations.slice(0, 5) : conversations
  const displayErrorMessage = toBusinessFriendlyQueryError(errorMessage)
  const hasConversationMessages = messages.length > 0
  const showWelcomeState = !isPending && !data && messages.length === 0 && !displayErrorMessage

  return (
    <ResourceLayout
      header={
        <PageHeader
          title="IntentOS"
          subtitle="Ask natural-language questions about product performance, payment outcomes and failures, or orders and fulfillment."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {activeContextId && (onCloseConversation || onNewConversation) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  title="Close active conversation (history is preserved)"
                  aria-label="Close active conversation"
                  onClick={onCloseConversation ?? onNewConversation}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="mr-1.5 size-3.5 text-muted-foreground"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                  Close
                </Button>
              ) : null}

              {onNewConversation ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  title="Start a fresh conversation"
                  onClick={onNewConversation}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    className="mr-1.5 size-3.5 text-emerald-400"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 3.5v9M3.5 8h9" />
                  </svg>
                  New Conversation
                </Button>
              ) : null}

              {onToggleHistory ? (
                <Button
                  type="button"
                  variant={isHistoryOpen ? 'default' : 'outline'}
                  size="sm"
                  aria-label="Conversation history"
                  aria-expanded={isHistoryOpen}
                  title="Toggle conversation history"
                  onClick={onToggleHistory}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="mr-1.5 size-3.5 text-sky-400"
                    aria-hidden="true"
                  >
                    <circle cx="8" cy="8" r="5.5" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 5v3.25l2 1.25" />
                  </svg>
                  History
                </Button>
              ) : null}
            </div>
          }
        />
      }
      main={
        <div className="relative flex min-h-[calc(100vh-11rem)] max-h-[calc(100vh-11rem)] gap-4 overflow-hidden">
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            <div
              ref={scrollContainerRef}
              onScroll={onScrollMessages}
              className="flex-1 overflow-y-auto px-2 pb-6 sm:px-4"
              aria-label="Conversation messages"
            >
              <div
                className={
                  showWelcomeState
                    ? 'mx-auto flex min-h-full w-full max-w-5xl flex-col justify-center gap-8 py-6'
                    : 'mx-auto flex w-full max-w-5xl flex-col gap-8'
                }
              >
              {displayErrorMessage && !hasConversationMessages ? (
                <Alert variant="destructive" role="alert">
                  <AlertTitle>Unable to run query</AlertTitle>
                  <AlertDescription>{displayErrorMessage}</AlertDescription>
                </Alert>
              ) : null}

              {showWelcomeState ? (
                <section
                  aria-label="Welcome to IntentOS"
                  className="mx-auto flex w-full max-w-3xl flex-col items-center text-center"
                >
                  <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl border border-border/80 bg-muted/60 text-foreground shadow-sm">
                    <SparklesIcon className="h-5 w-5" />
                  </div>
                  <h2 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                    Welcome to IntentOS.
                  </h2>
                  <p className="mt-2 text-base font-medium text-foreground/90 sm:text-lg">
                    What would you like to understand about your store today?
                  </p>
                  <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
                    Explore your business, uncover insights and take action—all through a simple conversation.
                  </p>

                  <div className="mt-8 grid w-full gap-3 text-left sm:grid-cols-2">
                    {WELCOME_SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion.id}
                        type="button"
                        onClick={() => {
                          onPromptChange?.(suggestion.prompt)
                          composerRef?.current?.focus()
                        }}
                        className="group flex flex-col justify-between rounded-xl border border-border/80 bg-card/70 p-4 text-left transition-colors hover:border-foreground/25 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex items-center gap-2">
                          <span className={`h-2 w-2 rounded-full ${suggestion.dotClass}`} aria-hidden="true" />
                          <span className="text-sm font-semibold text-foreground">{suggestion.title}</span>
                        </div>
                        <p className="mt-1.5 text-sm text-muted-foreground group-hover:text-foreground/85">
                          {suggestion.description}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {messages.length > 0 ? (
                <div className="flex flex-col gap-8">
                  {hasOlderMessages && onLoadOlderMessages ? (
                    <div className="flex justify-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isLoadingOlderMessages}
                        onClick={onLoadOlderMessages}
                      >
                        {isLoadingOlderMessages ? 'Loading older messages...' : 'Load older messages'}
                      </Button>
                    </div>
                  ) : null}

                  {messages.map((msg) =>
                    msg.role === 'user' ? (
                      <div key={msg.message_id} className="flex justify-end">
                        <div className="max-w-xl rounded-xl border border-primary/25 bg-primary/10 px-4 py-2.5 text-foreground shadow-xs">
                          <div className="mb-1 text-[11px] font-medium tracking-wide text-primary/80">
                            Your request
                          </div>
                          <p className="text-sm leading-relaxed break-words">{msg.prompt}</p>
                        </div>
                      </div>
                    ) : msg.response ? (
                      <div key={msg.message_id} className="flex min-w-0 flex-col gap-5">
                        <StructuredResponseView
                          response={msg.response}
                          outcomeFilter={outcomeFilter}
                          onOutcomeFilterChange={onOutcomeFilterChange}
                          expandedOrders={expandedOrders}
                          onToggleOrder={onToggleOrder}
                          onSelectSuggestedPrompt={onSelectSuggestedPrompt}
                          confirmingActionIds={confirmingActionIds}
                          cancellingActionIds={cancellingActionIds}
                          busyActionIds={busyActionIds}
                          resolvedActionStatuses={resolvedActionStatuses}
                          onConfirmAction={onConfirmAction}
                          onCancelAction={onCancelAction}
                          onEditAndRetry={onEditAndRetry}
                          isPending={isPending}
                          assistantMessageId={msg.message_id}
                        />
                      </div>
                    ) : null
                  )}
                </div>
              ) : null}

              {!isPending && messages.length === 0 && data ? (
                <StructuredResponseView
                  response={data}
                  outcomeFilter={outcomeFilter}
                  onOutcomeFilterChange={onOutcomeFilterChange}
                  expandedOrders={expandedOrders}
                  onToggleOrder={onToggleOrder}
                  onSelectSuggestedPrompt={onSelectSuggestedPrompt}
                  confirmingActionIds={confirmingActionIds}
                  cancellingActionIds={cancellingActionIds}
                  busyActionIds={busyActionIds}
                  resolvedActionStatuses={resolvedActionStatuses}
                  onConfirmAction={onConfirmAction}
                  onCancelAction={onCancelAction}
                  onEditAndRetry={onEditAndRetry}
                  isPending={isPending}
                />
              ) : null}

              {isPending ? (
                <Card role="status" aria-live="polite">
                  <CardHeader>
                    <CardTitle>Analyzing your query...</CardTitle>
                    <CardDescription>
                      Fetching verified store, reporting, or payment data.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <Skeleton className="h-16 w-full" />
                    <Skeleton className="h-16 w-full" />
                    <Skeleton className="h-16 w-full" />
                  </CardContent>
                </Card>
              ) : null}
              </div>
            </div>

            {showScrollToLatest && onScrollToLatest ? (
              <div className="pointer-events-none absolute right-3 bottom-36 z-20 flex justify-end sm:bottom-32">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Scroll to latest message"
                  title="Scroll to latest message"
                  onClick={onScrollToLatest}
                  className="pointer-events-auto border-primary/40 bg-card/95 text-primary shadow-md backdrop-blur hover:bg-muted"
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    className="mr-1 size-3.5"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 3v10m0 0l-3.5-3.5M8 13l3.5-3.5" />
                  </svg>
                  Latest
                </Button>
              </div>
            ) : null}

            <div className="sticky bottom-0 z-10 shrink-0 border-t bg-card/95 px-2 pt-3 pb-2.5 backdrop-blur sm:px-4">
              <div className="mx-auto w-full max-w-5xl space-y-2.5">
              {displayErrorMessage && hasConversationMessages ? (
                <Alert variant="destructive" role="alert">
                  <AlertTitle>Unable to run query</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                    <span>{displayErrorMessage}</span>
                    {canRetryDraft && onRetryDraft ? (
                      <Button type="button" variant="outline" size="sm" onClick={onRetryDraft}>
                        Retry
                      </Button>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="flex flex-wrap items-center gap-1.5 text-xs"
                  role="group"
                  aria-label="Investigation track"
                >
                  <span className="mr-1 font-medium text-muted-foreground">Track:</span>
                  {INVESTIGATION_TRACK_OPTIONS.map((option) => {
                    const isSelected = selectedTrack === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={isSelected}
                        disabled={isPending}
                        onClick={() => onTrackChange?.(option.value)}
                        className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
                          isSelected
                            ? 'border-primary/60 bg-primary/15 font-medium text-primary'
                            : 'border-border/70 bg-background/80 text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                        }`}
                      >
                        {option.label}
                      </button>
                    )
                  })}
                </div>
                <span className="hidden text-[11px] text-muted-foreground sm:inline">
                  Enter to run · Shift+Enter for new line
                </span>
              </div>
              <form
                className="flex flex-col gap-2 p-0.5 sm:flex-row sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault()
                  onSubmit?.()
                }}
              >
                <textarea
                  ref={composerRef}
                  aria-label="IntentOS prompt"
                  rows={2}
                  value={prompt}
                  onChange={(e) => onPromptChange?.(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      if (!isSubmitDisabled) {
                        onSubmit?.()
                      }
                    }
                  }}
                  placeholder={getTrackPlaceholder(selectedTrack)}
                  disabled={isPending}
                  className="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring flex min-h-[56px] w-full flex-1 resize-none rounded-md border px-3 py-2.5 text-sm leading-relaxed focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
                <Button type="submit" disabled={isSubmitDisabled} className="sm:h-[56px] sm:min-w-[112px]">
                  {isPending ? 'Analyzing...' : 'Run Query'}
                </Button>
              </form>
              </div>
            </div>
          </div>

          {isHistoryOpen ? (
            <>
              <div
                className="fixed inset-0 z-30 bg-black/40 lg:hidden"
                aria-hidden="true"
                onClick={onCloseHistory}
              />
              <aside
                aria-label="Conversation history panel"
                className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[90vw] flex-col border-l bg-card shadow-lg lg:static lg:z-auto lg:h-full lg:w-80 lg:shrink-0 lg:rounded-lg lg:border lg:shadow-none"
              >
                <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                  <div className="flex items-center gap-2">
                    {historyMode === 'all' && onBackToRecentConversations ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="Back to recent conversations"
                        onClick={onBackToRecentConversations}
                        className="h-7 px-2 text-xs text-sky-400 hover:text-sky-300"
                      >
                        ← Recent
                      </Button>
                    ) : null}
                    <span className="text-sm font-semibold">
                      {historyMode === 'all' ? 'All Conversations' : 'Recent Conversations'}
                    </span>
                  </div>
                  {onCloseHistory ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="Close history panel"
                      title="Close history panel"
                      onClick={onCloseHistory}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        className="size-4"
                        aria-hidden="true"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </Button>
                  ) : null}
                </div>

                <div className="flex-1 overflow-y-auto p-3">
                  {isLoadingConversations ? (
                    <div className="flex flex-col gap-2">
                      <Skeleton className="h-12 w-full rounded-md" />
                      <Skeleton className="h-12 w-full rounded-md" />
                      <Skeleton className="h-12 w-full rounded-md" />
                    </div>
                  ) : conversationsError ? (
                    <div className="flex flex-col gap-2 rounded-md border p-3">
                      <p className="text-xs text-muted-foreground">{conversationsError}</p>
                      {onRetryConversations ? (
                        <Button type="button" variant="outline" size="sm" onClick={onRetryConversations}>
                          Retry
                        </Button>
                      ) : null}
                    </div>
                  ) : displayedConversations.length === 0 ? (
                    <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                      No saved conversations yet. Run a query to start one.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1.5" role="list" aria-label="Saved conversations">
                      {displayedConversations.map((conv) => {
                        const isActive = conv.context_id === activeContextId
                        const subjectLabel = formatSubjectLabel(conv.active_subject)
                        const relativeTime = formatRelativeTime(conv.last_accessed_at)
                        return (
                          <button
                            key={conv.context_id}
                            type="button"
                            role="listitem"
                            aria-current={isActive ? 'true' : undefined}
                            title={conv.title}
                            onClick={() => onSelectConversation?.(conv.context_id)}
                            className={`flex w-full flex-col gap-1 rounded-md border px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                              isActive
                                ? 'border-primary/60 bg-muted/70 text-foreground'
                                : 'border-border/60 bg-transparent text-foreground hover:bg-muted/40'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className={`size-2 shrink-0 rounded-full ${
                                  isActive ? 'bg-primary' : 'bg-muted-foreground/40'
                                }`}
                                aria-hidden="true"
                              />
                              <span className="truncate text-sm font-medium">{conv.title}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 pl-4 text-[11px] text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                {subjectLabel ? (
                                  <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                                    {subjectLabel}
                                  </Badge>
                                ) : null}
                                <span>
                                  {conv.turn_count} {conv.turn_count === 1 ? 'turn' : 'turns'}
                                </span>
                              </div>
                              {relativeTime ? <span>{relativeTime}</span> : null}
                            </div>
                          </button>
                        )
                      })}

                      {historyMode === 'recent' && onViewAllConversations ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={onViewAllConversations}
                          className="mt-1 w-full justify-between text-xs text-sky-400 hover:text-sky-300"
                        >
                          <span>View all conversations</span>
                          <span aria-hidden="true">→</span>
                        </Button>
                      ) : null}

                      {historyMode === 'all' && hasMoreConversations && onLoadMoreConversations ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isLoadingMoreConversations}
                          onClick={onLoadMoreConversations}
                          className="mt-2 w-full text-xs"
                        >
                          {isLoadingMoreConversations ? 'Loading...' : 'Load more conversations'}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </div>
              </aside>
            </>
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
  const [activeContextId, setActiveContextId] = useState<string | null>(null)
  const [selectedTrack, setSelectedTrack] = useState<InvestigationTrack>('auto')
  const [messages, setMessages] = useState<ConversationMessageRecord[]>([])
  const [failedTurnsByContext, setFailedTurnsByContext] = useState<
    Record<string, ConversationMessageRecord[]>
  >({})
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [isLoadingConversations, setIsLoadingConversations] = useState(false)
  const [conversationsError, setConversationsError] = useState<string | null>(null)
  const [nextBeforeSequence, setNextBeforeSequence] = useState<number | null>(null)
  const [hasOlderMessages, setHasOlderMessages] = useState(false)
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [historyMode, setHistoryMode] = useState<'recent' | 'all'>('recent')
  const [hasMoreConversations, setHasMoreConversations] = useState(false)
  const [isLoadingMoreConversations, setIsLoadingMoreConversations] = useState(false)
  const [showScrollToLatest, setShowScrollToLatest] = useState(false)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const userScrolledUpRef = useRef(false)
  const [confirmingActionIds, setConfirmingActionIds] = useState<string[]>([])
  const [cancellingActionIds, setCancellingActionIds] = useState<string[]>([])
  const [resolvedActionStatuses, setResolvedActionStatuses] = useState<
    Record<string, ActionExecutionResponse['status']>
  >({})
  const [actionError, setActionError] = useState<string | null>(null)
  const [networkRetryError, setNetworkRetryError] = useState<string | null>(null)
  const [retryingFailedAssistantId, setRetryingFailedAssistantId] = useState<string | null>(null)
  const mutation = useIntentOsQuery()
  const confirmActionMutation = useConfirmIntentOsAction()
  const cancelActionMutation = useCancelIntentOsAction()

  async function refreshConversations(limit = historyMode === 'all' ? 20 : 5) {
    setIsLoadingConversations(true)
    setConversationsError(null)
    try {
      const res = await fetchIntentOsConversations(limit, 0)
      setConversations(res.conversations)
      setHasMoreConversations(res.has_more)
    } catch {
      setConversationsError('Recent conversations could not be loaded right now.')
    } finally {
      setIsLoadingConversations(false)
    }
  }

  useEffect(() => {
    void refreshConversations(5)
  }, [])

  function scrollToLatest(behavior: ScrollBehavior = 'smooth') {
    const el = scrollContainerRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior })
    userScrolledUpRef.current = false
    setShowScrollToLatest(false)
  }

  function handleScrollMessages() {
    const el = scrollContainerRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const isAwayFromBottom = distanceFromBottom > 120
    userScrolledUpRef.current = isAwayFromBottom
    setShowScrollToLatest(isAwayFromBottom)
  }

  useEffect(() => {
    if (!userScrolledUpRef.current && messages.length > 0) {
      scrollToLatest('auto')
    }
  }, [messages.length])

  function applyResponseSideEffects(response: IntentOSResponse) {
    if (response.intent === 'investigate_payments') {
      setOutcomeFilter('all')
      if (response.mode === 'order_lookup' && response.orders.length === 1 && response.orders[0]) {
        setExpandedOrders([response.orders[0].order_number])
      } else {
        setExpandedOrders([])
      }
    }
  }

  function submitPromptText(
    textToSubmit: string,
    replaceAssistantId?: string,
    overrideTrack?: InvestigationTrack
  ) {
    const validation = validateIntentPrompt(textToSubmit)
    if (validation) {
      setValidationError(validation)
      return
    }
    setValidationError(null)
    setHistoryError(null)
    setActionError(null)
    setNetworkRetryError(null)
    const trimmed = textToSubmit.trim()
    const targetRetryId = replaceAssistantId ?? retryingFailedAssistantId
    const convKey = activeContextId ?? '__new__'
    const effectiveTrack = overrideTrack ?? selectedTrack
    if (overrideTrack) {
      setSelectedTrack(overrideTrack)
    }

    mutation.mutate(
      { prompt: trimmed, contextId: activeContextId, investigationTrack: effectiveTrack },
      {
        onSuccess: (response) => {
          applyResponseSideEffects(response)
          const responseContext = 'context' in response ? response.context : undefined
          const nextContextId = responseContext?.context_id ?? activeContextId
          setActiveContextId(nextContextId ?? null)
          if (responseContext && responseContext.active_track !== undefined) {
            setSelectedTrack(responseContext.active_track ?? 'auto')
          }
          if (targetRetryId || convKey === '__new__') {
            setFailedTurnsByContext((prev) => {
              const next = { ...prev }
              if (targetRetryId && next[convKey]) {
                next[convKey] = replaceRetriedFailedPair(next[convKey], targetRetryId)
              }
              if (convKey === '__new__' && nextContextId && next.__new__) {
                delete next.__new__
              }
              return next
            })
          }
          const nowIso = new Date().toISOString()
          userScrolledUpRef.current = false
          setRetryingFailedAssistantId(null)
          setMessages((prev) => {
            const base = replaceRetriedFailedPair(prev, targetRetryId)
            return [
              ...base,
              {
                message_id: `local-user-${Date.now()}`,
                sequence: base.length + 1,
                role: 'user',
                prompt: trimmed,
                created_at: nowIso,
              },
              {
                message_id: `local-assistant-${Date.now()}`,
                sequence: base.length + 2,
                role: 'assistant',
                response,
                created_at: nowIso,
              },
            ]
          })
          setPrompt('')
          void refreshConversations(historyMode === 'all' ? 20 : 5)
        },
        onError: (err) => {
          const classified = classifyIntentOsQueryError(err, trimmed)
          if (classified.kind === 'preserve_draft') {
            setNetworkRetryError(classified.message)
            return
          }
          const nowIso = new Date().toISOString()
          const failedPair: ConversationMessageRecord[] = [
            {
              message_id: `local-failed-user-${Date.now()}`,
              sequence: 1,
              role: 'user',
              prompt: trimmed,
              created_at: nowIso,
            },
            {
              message_id: `local-failed-assistant-${Date.now()}`,
              sequence: 2,
              role: 'assistant',
              response: classified.response,
              created_at: nowIso,
            },
          ]
          userScrolledUpRef.current = false
          setRetryingFailedAssistantId(null)
          setFailedTurnsByContext((prev) => ({
            ...prev,
            [convKey]: [
              ...replaceRetriedFailedPair(prev[convKey] ?? [], targetRetryId),
              ...failedPair,
            ],
          }))
          setMessages((prev) => {
            const base = replaceRetriedFailedPair(prev, targetRetryId)
            return [
              ...base,
              { ...failedPair[0]!, sequence: base.length + 1 },
              { ...failedPair[1]!, sequence: base.length + 2 },
            ]
          })
          setPrompt('')
        },
      }
    )
  }

  function handleEditAndRetry(originalPrompt: string, assistantMessageId?: string) {
    setNetworkRetryError(null)
    setValidationError(null)
    setPrompt(originalPrompt)
    setRetryingFailedAssistantId(assistantMessageId ?? null)
    composerRef.current?.focus()
  }

  async function handleSelectConversation(contextId: string) {
    setHistoryError(null)
    setValidationError(null)
    try {
      const page = await fetchIntentOsConversationMessages(contextId)
      setActiveContextId(page.context.context_id)
      setSelectedTrack(page.context.active_track ?? 'auto')
      setActionError(null)
      setNetworkRetryError(null)
      setRetryingFailedAssistantId(null)
      userScrolledUpRef.current = false
      setMessages(
        mergePersistedAndFailedMessages(
          page.messages,
          failedTurnsByContext[page.context.context_id] ?? []
        )
      )
      setHasOlderMessages(page.has_more)
      setNextBeforeSequence(page.next_before_sequence)
    } catch (err) {
      setHistoryError(formatIntentOsError(err, 'general'))
    }
  }

  async function handleLoadOlderMessages() {
    if (!activeContextId || !nextBeforeSequence) return
    setIsLoadingOlderMessages(true)
    userScrolledUpRef.current = true
    try {
      const page = await fetchIntentOsConversationMessages(activeContextId, nextBeforeSequence)
      setMessages((prev) => [...page.messages, ...prev])
      setHasOlderMessages(page.has_more)
      setNextBeforeSequence(page.next_before_sequence)
    } catch (err) {
      setHistoryError(formatIntentOsError(err, 'general'))
    } finally {
      setIsLoadingOlderMessages(false)
    }
  }

  async function handleViewAllConversations() {
    setHistoryMode('all')
    await refreshConversations(20)
  }

  async function handleLoadMoreConversations() {
    if (!hasMoreConversations) return
    setIsLoadingMoreConversations(true)
    try {
      const res = await fetchIntentOsConversations(20, conversations.length)
      setConversations((prev) => [...prev, ...res.conversations])
      setHasMoreConversations(res.has_more)
    } catch {
      setConversationsError('Could not load additional conversations.')
    } finally {
      setIsLoadingMoreConversations(false)
    }
  }

  function handleNewConversation() {
    setActiveContextId(null)
    setSelectedTrack('auto')
    setMessages([])
    setFailedTurnsByContext((prev) => {
      if (!prev.__new__) return prev
      const next = { ...prev }
      delete next.__new__
      return next
    })
    setHasOlderMessages(false)
    setNextBeforeSequence(null)
    setValidationError(null)
    setHistoryError(null)
    setActionError(null)
    setNetworkRetryError(null)
    setRetryingFailedAssistantId(null)
    setShowScrollToLatest(false)
    userScrolledUpRef.current = false
    setPrompt('')
  }

  function handleToggleOrder(orderNumber: string) {
    setExpandedOrders((prev) =>
      prev.includes(orderNumber) ? prev.filter((item) => item !== orderNumber) : [...prev, orderNumber]
    )
  }

  function handleConfirmAction(actionId: string, payloadHash: string) {
    if (confirmingActionIds.includes(actionId) || cancellingActionIds.includes(actionId)) {
      return
    }
    setActionError(null)
    setConfirmingActionIds((prev) => (prev.includes(actionId) ? prev : [...prev, actionId]))
    confirmActionMutation.mutate(
      { actionId, payloadHash },
      {
        onSuccess: (result) => {
          setResolvedActionStatuses((prev) => ({ ...prev, [actionId]: result.status }))
          setMessages((prev) => [
            ...prev,
            {
              message_id: `local-action-exec-${Date.now()}`,
              sequence: prev.length + 1,
              role: 'assistant',
              response: result,
              created_at: new Date().toISOString(),
            },
          ])
        },
        onError: (err) => {
          setActionError(formatIntentOsError(err, 'general'))
        },
        onSettled: () => {
          setConfirmingActionIds((prev) => prev.filter((id) => id !== actionId))
        },
      }
    )
  }

  function handleCancelAction(actionId: string) {
    if (confirmingActionIds.includes(actionId) || cancellingActionIds.includes(actionId)) {
      return
    }
    setActionError(null)
    setCancellingActionIds((prev) => (prev.includes(actionId) ? prev : [...prev, actionId]))
    cancelActionMutation.mutate(actionId, {
      onSuccess: (result) => {
        setResolvedActionStatuses((prev) => ({ ...prev, [actionId]: result.status }))
        setMessages((prev) => [
          ...prev,
          {
            message_id: `local-action-cancel-${Date.now()}`,
            sequence: prev.length + 1,
            role: 'assistant',
            response: result,
            created_at: new Date().toISOString(),
          },
        ])
      },
      onError: (err) => {
        setActionError(formatIntentOsError(err, 'general'))
      },
      onSettled: () => {
        setCancellingActionIds((prev) => prev.filter((id) => id !== actionId))
      },
    })
  }

  const activeErrorMessage = validationError ?? historyError ?? actionError ?? networkRetryError

  return (
    <IntentOsView
      prompt={prompt}
      onPromptChange={(value) => {
        setPrompt(value)
        if (validationError) setValidationError(null)
        if (networkRetryError) setNetworkRetryError(null)
      }}
      onSubmit={() => submitPromptText(prompt)}
      isPending={mutation.isPending}
      errorMessage={activeErrorMessage}
      data={mutation.data ?? null}
      outcomeFilter={outcomeFilter}
      onOutcomeFilterChange={setOutcomeFilter}
      expandedOrders={expandedOrders}
      onToggleOrder={handleToggleOrder}
      activeContextId={activeContextId}
      messages={messages}
      conversations={conversations}
      isLoadingConversations={isLoadingConversations}
      conversationsError={conversationsError}
      hasOlderMessages={hasOlderMessages}
      isLoadingOlderMessages={isLoadingOlderMessages}
      isHistoryOpen={isHistoryOpen}
      historyMode={historyMode}
      hasMoreConversations={hasMoreConversations}
      isLoadingMoreConversations={isLoadingMoreConversations}
      showScrollToLatest={showScrollToLatest}
      scrollContainerRef={scrollContainerRef}
      onScrollMessages={handleScrollMessages}
      onScrollToLatest={() => scrollToLatest('smooth')}
      onToggleHistory={() => setIsHistoryOpen((prev) => !prev)}
      onCloseHistory={() => setIsHistoryOpen(false)}
      onViewAllConversations={() => void handleViewAllConversations()}
      onBackToRecentConversations={() => setHistoryMode('recent')}
      onLoadMoreConversations={() => void handleLoadMoreConversations()}
      onNewConversation={handleNewConversation}
      onCloseConversation={handleNewConversation}
      onRetryConversations={() => void refreshConversations(historyMode === 'all' ? 20 : 5)}
      onSelectConversation={(cid) => void handleSelectConversation(cid)}
      onLoadOlderMessages={() => void handleLoadOlderMessages()}
      onSelectSuggestedPrompt={(suggested, replaceId, targetTrack) =>
        submitPromptText(suggested, replaceId, targetTrack)
      }
      confirmingActionIds={confirmingActionIds}
      cancellingActionIds={cancellingActionIds}
      resolvedActionStatuses={resolvedActionStatuses}
      onConfirmAction={handleConfirmAction}
      onCancelAction={handleCancelAction}
      onEditAndRetry={handleEditAndRetry}
      onRetryDraft={() => submitPromptText(prompt)}
      canRetryDraft={Boolean(networkRetryError)}
      selectedTrack={selectedTrack}
      onTrackChange={setSelectedTrack}
      composerRef={composerRef}
    />
  )
}
