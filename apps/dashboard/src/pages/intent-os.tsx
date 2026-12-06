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
import { useEffect, useRef, useState } from 'react'
import { ActionExecutionCard, ActionPreviewCard } from '../components/intent-os/action-preview-card'
import { FailedQueryCard } from '../components/intent-os/failed-query-card'
import { OrderIntelligenceResults } from '../components/intent-os/order-intelligence-results'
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
  type ProductIntelligenceResponse,
  useCancelIntentOsAction,
  useConfirmIntentOsAction,
  useIntentOsQuery,
  validateIntentPrompt,
} from '../hooks/use-intent-os-query'
import { type OutcomeFilter, PaymentInvestigationResults } from './intent-os-payments'

export const INTENT_PROMPT_PLACEHOLDER =
  'Ask about products, orders, payments, or fulfillment... (Shift+Enter for new line)'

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
  onSelectSuggestedPrompt?: (suggestedPrompt: string) => void
  confirmingActionIds?: string[]
  cancellingActionIds?: string[]
  busyActionIds?: string[]
  resolvedActionStatuses?: Record<string, ActionExecutionResponse['status']>
  onConfirmAction?: (actionId: string, payloadHash: string) => void
  onCancelAction?: (actionId: string) => void
  onEditAndRetry?: (originalPrompt: string, assistantMessageId?: string) => void
  onRetryDraft?: () => void
  canRetryDraft?: boolean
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

function ClarificationResults({
  data,
  onSelectPrompt,
}: {
  data: ClarificationRequiredResponse
  onSelectPrompt?: (prompt: string) => void
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Clarification Needed</CardTitle>
          <Badge variant="outline">{data.code}</Badge>
        </div>
        <CardDescription>{data.question}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {data.possible_interpretations.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {data.possible_interpretations.map((interp) => (
              <button
                key={interp.label}
                type="button"
                onClick={() => onSelectPrompt?.(interp.example_prompt)}
                className="rounded-md border p-3 text-left transition-colors hover:bg-muted/50"
              >
                <div className="font-medium">{interp.label}</div>
                <div className="text-muted-foreground text-xs">{interp.description}</div>
              </button>
            ))}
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
  return (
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
  assistantMessageId,
}: {
  response: IntentOSResponse
  outcomeFilter: OutcomeFilter
  onOutcomeFilterChange?: (filter: OutcomeFilter) => void
  expandedOrders: string[]
  onToggleOrder?: (orderNumber: string) => void
  onSelectSuggestedPrompt?: (prompt: string) => void
  confirmingActionIds?: string[]
  cancellingActionIds?: string[]
  busyActionIds?: string[]
  resolvedActionStatuses?: Record<string, ActionExecutionResponse['status']>
  onConfirmAction?: (actionId: string, payloadHash: string) => void
  onCancelAction?: (actionId: string) => void
  onEditAndRetry?: (originalPrompt: string, assistantMessageId?: string) => void
  assistantMessageId?: string
}) {
  if (response.intent === 'clarification_required') {
    return <ClarificationResults data={response} onSelectPrompt={onSelectSuggestedPrompt} />
  }
  if (response.intent === 'failed_query') {
    return (
      <FailedQueryCard
        data={response}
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
  composerRef,
}: IntentOsViewProps) {
  const isSubmitDisabled = isPending || prompt.trim().length === 0
  const displayedConversations = historyMode === 'recent' ? conversations.slice(0, 5) : conversations
  const displayErrorMessage = toBusinessFriendlyQueryError(errorMessage)
  const hasConversationMessages = messages.length > 0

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
                  variant={isHistoryOpen ? 'secondary' : 'outline'}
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
                  {conversations.length > 0 ? (
                    <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-[10px]">
                      {conversations.length}
                    </Badge>
                  ) : null}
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
              className="flex-1 space-y-4 overflow-y-auto pr-1 pb-6"
              aria-label="Conversation messages"
            >
              {displayErrorMessage && !hasConversationMessages ? (
                <Alert variant="destructive">
                  <AlertTitle>Unable to run query</AlertTitle>
                  <AlertDescription>{displayErrorMessage}</AlertDescription>
                </Alert>
              ) : null}

              {!isPending && !data && messages.length === 0 && !displayErrorMessage ? (
                <Card>
                  <CardHeader>
                    <CardTitle>Ready for your question</CardTitle>
                    <CardDescription>
                      Ask a natural-language question below about product performance, payment outcomes and failures, or orders and fulfillment to view verified Spree insights.
                    </CardDescription>
                  </CardHeader>
                </Card>
              ) : null}

              {messages.length > 0 ? (
                <div className="flex flex-col gap-4">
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
                        <div className="bg-primary text-primary-foreground max-w-2xl rounded-lg px-4 py-2 text-sm">
                          {msg.prompt}
                        </div>
                      </div>
                    ) : msg.response ? (
                      <div key={msg.message_id} className="flex flex-col gap-4">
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
                />
              ) : null}

              {isPending ? (
                <Card>
                  <CardHeader>
                    <CardTitle>Analyzing your query...</CardTitle>
                    <CardDescription>
                      Fetching verified store, reporting, or payment data from Spree.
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

            {showScrollToLatest && onScrollToLatest ? (
              <div className="pointer-events-none absolute right-3 bottom-24 z-20 flex justify-end">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label="Scroll to latest message"
                  title="Scroll to latest message"
                  onClick={onScrollToLatest}
                  className="pointer-events-auto border border-primary/30 bg-secondary/95 text-primary shadow-md hover:bg-secondary"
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

            <div className="sticky bottom-0 z-10 shrink-0 space-y-2 border-t bg-card/95 pt-3 pb-1 backdrop-blur">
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
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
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
                  placeholder={INTENT_PROMPT_PLACEHOLDER}
                  disabled={isPending}
                  className="border-input bg-background ring-offset-background placeholder:text-muted-foreground focus-visible:ring-ring flex min-h-[52px] w-full flex-1 resize-none rounded-md border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
                <Button type="submit" disabled={isSubmitDisabled} className="sm:h-[52px]">
                  {isPending ? 'Analyzing...' : 'Run Query'}
                </Button>
              </form>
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
  const [messages, setMessages] = useState<ConversationMessageRecord[]>([])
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

  function submitPromptText(textToSubmit: string) {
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
    const targetRetryId = retryingFailedAssistantId

    mutation.mutate(
      { prompt: trimmed, contextId: activeContextId },
      {
        onSuccess: (response) => {
          applyResponseSideEffects(response)
          const nextContextId = response.context?.context_id ?? activeContextId
          setActiveContextId(nextContextId ?? null)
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
          userScrolledUpRef.current = false
          setRetryingFailedAssistantId(null)
          setMessages((prev) => {
            const base = replaceRetriedFailedPair(prev, targetRetryId)
            return [
              ...base,
              {
                message_id: `local-failed-user-${Date.now()}`,
                sequence: base.length + 1,
                role: 'user',
                prompt: trimmed,
                created_at: nowIso,
              },
              {
                message_id: `local-failed-assistant-${Date.now()}`,
                sequence: base.length + 2,
                role: 'assistant',
                response: classified.response,
                created_at: nowIso,
              },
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
      userScrolledUpRef.current = false
      setMessages(page.messages)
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
    setMessages([])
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
      onSelectSuggestedPrompt={(suggested) => submitPromptText(suggested)}
      confirmingActionIds={confirmingActionIds}
      cancellingActionIds={cancellingActionIds}
      resolvedActionStatuses={resolvedActionStatuses}
      onConfirmAction={handleConfirmAction}
      onCancelAction={handleCancelAction}
      onEditAndRetry={handleEditAndRetry}
      onRetryDraft={() => submitPromptText(prompt)}
      canRetryDraft={Boolean(networkRetryError)}
      composerRef={composerRef}
    />
  )
}
