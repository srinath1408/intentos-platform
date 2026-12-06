import { SpreeError } from '@spree/admin-sdk'
import { adminClient } from '@spree/dashboard-core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_INTENT_PROMPT,
  executeIntentOsQuery,
  formatIntentOsError,
  type OrderIntelligenceResponse,
  type PaymentInvestigationResponse,
  type ProductIntelligenceResponse,
  validateIntentPrompt,
} from '../hooks/use-intent-os-query'
import { AuthShell as IntentOsAuthShell } from '../components/intent-os/intentos-auth-shell'
import enLocale from '../locales/en.json'
import {
  formatReportCutoffTimestamp,
  formatReportingPeriodRange,
  formatReportingPreset,
} from '../components/intent-os/product-methodology'
import {
  getTrackPlaceholder,
  INTENT_PROMPT_PLACEHOLDER,
  IntentOsPage,
  IntentOsView,
  mergePersistedAndFailedMessages,
} from './intent-os'

const SAMPLE_RESPONSE: ProductIntelligenceResponse = {
  intent: 'compare_top_products',
  period: {
    preset: 'month_to_date',
    start: '2026-12-01T00:00:00Z',
    end: '2026-12-03T23:59:59Z',
    timezone: 'UTC',
  },
  currency: 'INR',
  ranking: {
    method: 'weighted_normalized_score',
    revenue_weight: 0.5,
    units_weight: 0.5,
    tie_breakers: ['net_revenue desc', 'units_sold desc', 'product_id asc'],
  },
  totals: {
    net_revenue: 368892,
    gross_revenue: 368892,
    units_sold: 8,
    products_with_sales: 13,
  },
  products: [
    {
      rank: 1,
      product_id: 'prod_1',
      name: 'Automatic Espresso Machine',
      slug: 'automatic-espresso-machine',
      thumbnail_url: null,
      retail_price: { display: '₹74,799.00', amount: 74799, currency: 'INR' },
      units_sold: 3,
      net_revenue: { amount: 224397, display: '₹224,397.00', currency: 'INR' },
      gross_revenue: { amount: 224397, display: '₹224,397.00', currency: 'INR' },
      shares: { revenue_share_pct: 39.17, units_share_pct: 10 },
      score: 24.59,
    },
    {
      rank: 2,
      product_id: 'prod_2',
      name: 'Semi-Automatic Espresso Machine',
      slug: 'semi-automatic-espresso-machine',
      thumbnail_url: null,
      retail_price: { display: '₹46,749.00', amount: 46749, currency: 'INR' },
      units_sold: 2,
      net_revenue: { amount: 93498, display: '₹93,498.00', currency: 'INR' },
      gross_revenue: { amount: 93498, display: '₹93,498.00', currency: 'INR' },
      shares: { revenue_share_pct: 16.32, units_share_pct: 6.67 },
      score: 11.49,
    },
    {
      rank: 3,
      product_id: 'prod_3',
      name: 'High Speed Blender 2.0L',
      slug: 'high-speed-blender',
      thumbnail_url: null,
      retail_price: { display: '₹16,999.00', amount: 16999, currency: 'INR' },
      units_sold: 3,
      net_revenue: { amount: 50997, display: '₹50,997.00', currency: 'INR' },
      gross_revenue: { amount: 50997, display: '₹50,997.00', currency: 'INR' },
      shares: { revenue_share_pct: 8.9, units_share_pct: 10 },
      score: 9.45,
    },
  ],
  explanation: ['Ranked by 50% revenue share and 50% units share.'],
  limitations: ['Unrefunded returns are not deducted from units_sold.'],
  authorization_context: {
    spree_auth_mode: 'user_jwt',
    per_user_rbac_propagated: true,
  },
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('IntentOS Dashboard Integration', () => {
  it('renders initial empty input with placeholder and disabled submit until valid text is entered', () => {
    const emptyHtml = renderToStaticMarkup(
      <IntentOsView prompt="" isPending={false} errorMessage={null} data={null} />
    )

    expect(emptyHtml).toContain('IntentOS')
    expect(emptyHtml).toContain('Welcome to IntentOS.')
    expect(emptyHtml).toContain('What would you like to understand about your store today?')
    expect(emptyHtml).toContain(
      'Explore your business, uncover insights and take action—all through a simple conversation.'
    )
    expect(emptyHtml).toContain('Product Insights')
    expect(emptyHtml).toContain('Discover your best-selling products.')
    expect(emptyHtml).toContain('Order Operations')
    expect(emptyHtml).toContain('Find orders waiting for fulfilment.')
    expect(emptyHtml).toContain('Payment Insights')
    expect(emptyHtml).toContain('Investigate failed and recovered payments.')
    expect(emptyHtml).toContain('Fulfilment Planning')
    expect(emptyHtml).toContain('Build a prioritized fulfilment plan.')
    expect(emptyHtml).not.toContain('Ready for your question')
    expect(emptyHtml).toContain('<textarea')
    expect(emptyHtml).toContain(`placeholder="${INTENT_PROMPT_PLACEHOLDER}"`)
    expect(emptyHtml).toContain('disabled=""')
    expect(emptyHtml).not.toContain('Top Ranked Products')
    expect(emptyHtml).not.toContain('Examples:')
    expect(emptyHtml).toContain('sticky bottom-0')

    const validHtml = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={false} errorMessage={null} data={null} />
    )
    expect(validHtml).not.toContain('disabled=""')
  })

  it('initializes IntentOsPage with an empty prompt input and placeholder', () => {
    const queryClient = new QueryClient()
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <IntentOsPage />
      </QueryClientProvider>
    )

    expect(html).toContain('></textarea>')
    expect(html).toContain(`placeholder="${INTENT_PROMPT_PLACEHOLDER}"`)
    expect(html).toContain('disabled=""')
  })

  it('calls adminClient.request with POST /intent-os/query and renders returned ranking', async () => {
    const requestSpy = vi.spyOn(adminClient, 'request').mockResolvedValue(SAMPLE_RESPONSE)

    const result = await executeIntentOsQuery(`  ${DEFAULT_INTENT_PROMPT}  `)
    expect(requestSpy).toHaveBeenCalledWith('POST', '/intent-os/query', {
      body: { prompt: DEFAULT_INTENT_PROMPT },
    })
    if (result.intent !== 'compare_top_products') {
      throw new Error('Expected compare_top_products response')
    }
    expect(result.products).toHaveLength(3)

    const html = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={false} errorMessage={null} data={result} />
    )

    expect(html).toContain('Top Ranked Products')
    expect(html).not.toContain('Orders Evaluated')
    expect(html).toContain('Month to date')
    expect(html).toContain('December 1–3, 2026')
    expect(html).toContain('INR')
    expect(html).toContain('Automatic Espresso Machine')
    expect(html).toContain('₹74,799.00')
    expect(html).toContain('₹224,397.00')
    expect(html).toContain('24.59%')
    expect(html).toContain('Semi-Automatic Espresso Machine')
    expect(html).toContain('High Speed Blender 2.0L')
    expect(html).toContain('Methodology &amp; scope details')
    expect(html).toContain('How the performance score works')
    expect(html).toContain('Sales are calculated from completed, non-cancelled orders and grouped by product.')
    expect(html).toContain('The score measures sales performance, not profit margin or product quality.')
    expect(html).toContain('24.59%')
    expect(html).not.toContain('month_to_date')
    expect(html).not.toContain('weighted_normalized_score')
    expect(html).not.toContain('2026-12-01T')
    expect(html).not.toContain('product_net_revenue')
    expect(html).not.toContain('product_units_sold')
    expect(html).not.toContain('line_items')
    expect(html).not.toContain('parent_product')
    expect(html).not.toContain('pre_tax_amount')
  })

  it('renders pending state and disables submission while loading', () => {
    const html = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={true} errorMessage={null} data={null} />
    )

    expect(html).toContain('Analyzing...')
    expect(html).toContain('Analyzing your query...')
    expect(html).toContain('disabled=""')
  })

  it('dispatches investigate_payments responses in IntentOsView without rendering product rankings', () => {
    const paymentResponse: PaymentInvestigationResponse = {
      intent: 'investigate_payments',
      mode: 'order_lookup',
      period: null,
      currency: 'INR',
      currencies_present: ['INR'],
      coverage: {
        truncated: false,
        orders_scanned: 1,
        maximum_orders: 1,
        total_matching_orders: 1,
        coverage_warning: null,
      },
      summary: {
        orders_evaluated: 1,
        unique_affected_orders: 1,
        recovered_orders_count: 1,
        unresolved_failed_orders_count: 0,
        canceled_voided_orders_count: 0,
        total_payment_attempts: 2,
        completed_attempts_count: 1,
        failed_attempts_count: 1,
        voided_attempts_count: 0,
      },
      orders: [
        {
          order_number: 'R1072',
          order_status: 'placed',
          payment_status: 'paid',
          outcome: 'recovered',
          currency: 'INR',
          total: 5534,
          payment_total: 5534,
          attempts_count: 2,
          failed_attempts_count: 1,
          voided_attempts_count: 0,
          completed_attempts_count: 1,
          created_at: '2026-12-01T19:17:18Z',
          canceled_at: null,
          attempts: [],
        },
      ],
      explanation: ['Inspected order R1072.'],
      limitations: ['Read-only Admin API v3 inspection.'],
      authorization_context: {
        spree_auth_mode: 'user_jwt',
        per_user_rbac_propagated: true,
      },
    }

    const html = renderToStaticMarkup(
      <IntentOsView prompt="Investigate order R1072." isPending={false} errorMessage={null} data={paymentResponse} />
    )

    expect(html).toContain('Order Lookup')
    expect(html).toContain('R1072')
    expect(html).toContain('Recovered payment')
    expect(html).not.toContain('Top Ranked Products')
    expect(html).not.toContain('Order Intelligence Notes')
  })

  it('renders investigate_orders lookup, filter/empty, summary, and truncation/mixed-currency warnings in isolation', () => {
    const orderLookup: OrderIntelligenceResponse = {
      intent: 'investigate_orders',
      mode: 'order_lookup',
      period: null,
      currency: 'INR',
      currencies_present: ['INR'],
      coverage: {
        truncated: false,
        orders_scanned: 1,
        maximum_orders: 1,
        total_matching_orders: 1,
        coverage_warning: null,
      },
      summary: {
        orders_evaluated: 1,
        counts_by_status: { placed: 1 },
        counts_by_fulfillment_status: { delivered: 1 },
        canceled_count: 0,
        unfulfilled_count: 0,
        delivered_count: 1,
        multi_shipment_count: 0,
        totals_by_currency: [{ currency: 'INR', order_count: 1, total_amount: 5534 }],
      },
      orders: [
        {
          order_number: 'R1072',
          order_status: 'placed',
          payment_status: 'paid',
          fulfillment_status: 'delivered',
          currency: 'INR',
          total: 5534,
          total_quantity: 1,
          created_at: '2026-12-01T10:00:00Z',
          completed_at: '2026-12-01T10:01:00Z',
          canceled_at: null,
          cancel_reason_name: null,
          items: [
            { name: 'Espresso Machine', quantity: 1, unit_price: 5534, total: 5534, currency: 'INR' },
          ],
          fulfillments: [
            {
              number: 'F1001',
              status: 'delivered',
              fulfillment_type: 'shipping',
              fulfilled_at: '2026-12-01T12:00:00Z',
              delivered_at: '2026-12-02T14:00:00Z',
              tracking: 'TRK-999',
              tracking_url: 'https://track.example.com/TRK-999',
            },
          ],
        },
      ],
      explanation: ['Inspected order R1072.'],
      limitations: ['Customer PII excluded.'],
      authorization_context: { spree_auth_mode: 'user_jwt', per_user_rbac_propagated: true },
    }

    const lookupHtml = renderToStaticMarkup(
      <IntentOsView prompt="Show me order R1072." isPending={false} errorMessage={null} data={orderLookup} />
    )
    expect(lookupHtml).toContain('Order Details')
    expect(lookupHtml).toContain('R1072')
    expect(lookupHtml).toContain('Espresso Machine')
    expect(lookupHtml).toContain('F1001')
    expect(lookupHtml).toContain('TRK-999')
    expect(lookupHtml).not.toContain('Top Ranked Products')
    expect(lookupHtml).not.toContain('Recovered Payments')

    const emptyFilterHtml = renderToStaticMarkup(
      <IntentOsView
        prompt="Show orders with multiple shipments."
        isPending={false}
        errorMessage={null}
        data={{
          ...orderLookup,
          mode: 'filter_orders',
          filter: 'multi_shipment',
          period: { preset: 'month_to_date', start: '2026-12-01T00:00:00Z', end: '2026-12-03T23:59:59Z', timezone: 'UTC' },
          coverage: {
            truncated: true,
            orders_scanned: 250,
            maximum_orders: 250,
            total_matching_orders: 310,
            coverage_warning: 'Results truncated: scanned 250 of 310 matching orders (maximum scan cap: 250).',
          },
          currency: 'MIXED',
          currencies_present: ['INR', 'USD'],
          orders: [],
        }}
      />
    )
    expect(emptyFilterHtml).toContain('Partial order coverage')
    expect(emptyFilterHtml).toContain('Multiple currencies detected')
    expect(emptyFilterHtml).toContain('No matching orders were found for this filter and period.')

    const summaryHtml = renderToStaticMarkup(
      <IntentOsView
        prompt="Summarize this month's order activity."
        isPending={false}
        errorMessage={null}
        data={{
          ...orderLookup,
          mode: 'order_summary',
          period: { preset: 'month_to_date', start: '2026-12-01T00:00:00Z', end: '2026-12-03T23:59:59Z', timezone: 'UTC' },
          orders: [],
        }}
      />
    )
    expect(summaryHtml).toContain('Order Activity Summary')
    expect(summaryHtml).toContain('By Order Status')
    expect(summaryHtml).toContain('By Fulfillment Status')

    const awaitingHtml = renderToStaticMarkup(
      <IntentOsView
        prompt="How many orders are awaiting shipment?"
        isPending={false}
        errorMessage={null}
        data={{
          ...orderLookup,
          mode: 'filter_orders',
          filter: 'awaiting_shipment',
          period: { preset: 'month_to_date', start: '2026-12-01T00:00:00Z', end: '2026-12-03T23:59:59Z', timezone: 'UTC' },
          summary: {
            orders_evaluated: 16,
            counts_by_status: { placed: 16 },
            counts_by_fulfillment_status: { unfulfilled: 8, fulfilled: 8 },
            canceled_count: 0,
            unfulfilled_count: 8,
            delivered_count: 0,
            multi_shipment_count: 0,
            totals_by_currency: [{ currency: 'INR', order_count: 16, total_amount: 144624 }],
          },
          orders: [],
        }}
      />
    )
    expect(awaitingHtml).toContain('Orders Evaluated')
    expect(awaitingHtml).toContain('Unfulfilled')
    expect(awaitingHtml).toContain('Fulfilled')
    expect(awaitingHtml).toContain('Delivered')
    expect(awaitingHtml).toContain('Canceled')
    expect(awaitingHtml).toContain('Multi-Shipment')
    expect(awaitingHtml).toContain('>16<')
    expect(awaitingHtml).toContain('>8<')
  })

  it('renders sanitized API error states without exposing credentials', () => {
    const err403 = new SpreeError(
      { error: { code: 'spree_api_error', message: 'Insufficient Spree permissions' } },
      403
    )
    const msg403 = formatIntentOsError(err403)
    expect(msg403).toBe('You do not have permission to view product intelligence for this store.')

    const err401 = new SpreeError(
      { error: { code: 'spree_api_error', message: 'Spree authentication failed' } },
      401
    )
    expect(formatIntentOsError(err401)).toBe('Your admin session could not be authenticated. Please sign in again.')

    const html = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={false} errorMessage={msg403} data={null} />
    )
    expect(html).toContain('Unable to run query')
    expect(html).toContain(msg403)
  })

  it('validates empty prompts and disables submit when prompt is blank', async () => {
    const requestSpy = vi.spyOn(adminClient, 'request')

    expect(validateIntentPrompt('   ')).toBe('Please enter a business question before submitting.')
    await expect(executeIntentOsQuery('   ')).rejects.toThrow('Please enter a business question before submitting.')
    expect(requestSpy).not.toHaveBeenCalled()

    const html = renderToStaticMarkup(
      <IntentOsView
        prompt="   "
        isPending={false}
        errorMessage="Please enter a business question before submitting."
        data={null}
      />
    )
    expect(html).toContain('disabled=""')
    expect(html).toContain('Please enter a business question before submitting.')
  })

  it('sends context_id when continuing a conversation and renders clarification, history, and lazy older-message controls', async () => {
    const requestSpy = vi.spyOn(adminClient, 'request').mockResolvedValueOnce({
      intent: 'clarification_required',
      status: 'clarification_required',
      code: 'missing_product_comparison_criterion',
      question: 'How would you like to rank products?',
      missing_fields: ['ranking_criterion'],
      possible_interpretations: [],
      suggested_prompts: ['Revenue', 'Units sold'],
      authorization_context: { spree_auth_mode: 'user_jwt', per_user_rbac_propagated: true },
    })

    await executeIntentOsQuery('Give me a product overview', '00000000-0000-4000-8000-000000000001')
    expect(requestSpy).toHaveBeenCalledWith('POST', '/intent-os/query', {
      body: {
        prompt: 'Give me a product overview',
        context_id: '00000000-0000-4000-8000-000000000001',
      },
    })

    const sevenConversations = Array.from({ length: 7 }, (_, i) => ({
      context_id: `00000000-0000-4000-8000-00000000000${i + 1}`,
      title: i === 0 ? 'Give me a product overview' : `Conversation ${i + 1}`,
      active_subject: 'compare_top_products',
      turn_count: 1,
      created_at: '2026-12-06T00:00:00Z',
      last_accessed_at: '2026-12-06T00:01:00Z',
      expires_at: '2026-12-08T00:01:00Z',
    }))

    // Closed history panel does not render the right drawer, while sticky bottom composer and messages remain
    const closedPanelHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        activeContextId="00000000-0000-4000-8000-000000000001"
        hasOlderMessages={true}
        isHistoryOpen={false}
        showScrollToLatest={true}
        onToggleHistory={() => {}}
        onNewConversation={() => {}}
        onLoadOlderMessages={() => {}}
        onScrollToLatest={() => {}}
        conversations={sevenConversations}
        messages={[
          {
            message_id: 'm1',
            sequence: 1,
            role: 'user',
            prompt: 'Give me a product overview',
            created_at: '2026-12-06T00:00:00Z',
          },
          {
            message_id: 'm2',
            sequence: 2,
            role: 'assistant',
            created_at: '2026-12-06T00:00:01Z',
            response: {
              intent: 'clarification_required',
              status: 'clarification_required',
              code: 'missing_product_comparison_criterion',
              question: 'How would you like to rank products?',
              missing_fields: ['ranking_criterion'],
              possible_interpretations: [],
              suggested_prompts: ['Revenue', 'Units sold'],
              authorization_context: { spree_auth_mode: 'user_jwt', per_user_rbac_propagated: true },
            },
          },
        ]}
      />
    )

    expect(closedPanelHtml).toContain('Conversation history')
    expect(closedPanelHtml).toContain('New Conversation')
    expect(closedPanelHtml).not.toContain('Close active conversation')
    expect(closedPanelHtml).not.toContain('>Close<')
    expect(closedPanelHtml).toContain('sticky bottom-0')
    expect(closedPanelHtml).toContain('pb-6')
    expect(closedPanelHtml).toContain('Scroll to latest message')
    expect(closedPanelHtml).toContain('Load older messages')
    expect(closedPanelHtml).toContain('Clarification Needed')
    expect(closedPanelHtml).toContain('How would you like to rank products?')
    expect(closedPanelHtml).toContain('Revenue')
    expect(closedPanelHtml).not.toContain('Ready for your question')
    expect(closedPanelHtml).not.toContain('Conversation history panel')

    // Open history panel in recent mode shows 5 most recent + View all conversations
    const recentPanelHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        activeContextId="00000000-0000-4000-8000-000000000001"
        isHistoryOpen={true}
        historyMode="recent"
        conversations={sevenConversations}
        onCloseHistory={() => {}}
        onViewAllConversations={() => {}}
      />
    )
    expect(recentPanelHtml).toContain('Conversation history panel')
    expect(recentPanelHtml).toContain('Recent Conversations')
    expect(recentPanelHtml).toContain('Give me a product overview')
    expect(recentPanelHtml).toContain('Conversation 5')
    expect(recentPanelHtml).not.toContain('Conversation 6')
    expect(recentPanelHtml).toContain('View all conversations')

    // Full history mode shows all loaded conversations, Back to recent, and Load more
    const fullPanelHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        isHistoryOpen={true}
        historyMode="all"
        hasMoreConversations={true}
        conversations={sevenConversations}
        onCloseHistory={() => {}}
        onBackToRecentConversations={() => {}}
        onLoadMoreConversations={() => {}}
      />
    )
    expect(fullPanelHtml).toContain('All Conversations')
    expect(fullPanelHtml).toContain('Back to recent conversations')
    expect(fullPanelHtml).toContain('Conversation 7')
    expect(fullPanelHtml).toContain('Load more conversations')

    // Empty & error states inside right history panel
    const emptyPanelHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        isHistoryOpen={true}
        conversations={[]}
      />
    )
    expect(emptyPanelHtml).toContain('No saved conversations yet.')

    const bgErrorHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        isHistoryOpen={true}
        conversationsError="Recent conversations could not be loaded right now."
        onRetryConversations={() => {}}
      />
    )
    expect(bgErrorHtml).toContain('Recent conversations could not be loaded right now.')
    expect(bgErrorHtml).toContain('Retry')
    expect(bgErrorHtml).not.toContain('Unable to run query')
  })

  it('renders the compact investigation track selector with Auto and all four tracks, and sends investigation_track in query payload', async () => {
    const html = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        selectedTrack="payments"
        onTrackChange={() => {}}
      />
    )

    expect(html).toContain('aria-label="Investigation track"')
    expect(html).toContain('>Auto</button>')
    expect(html).toContain('>Products</button>')
    expect(html).toContain('>Orders</button>')
    expect(html).toContain('>Payments</button>')
    expect(html).toContain('>Fulfillment</button>')
    expect(html).toContain('aria-pressed="true"')

    const requestSpy = vi
      .spyOn(adminClient, 'request')
      .mockResolvedValueOnce(SAMPLE_RESPONSE)

    await executeIntentOsQuery('Compare top 3 products this month', 'ctx-123', 'products')

    expect(requestSpy).toHaveBeenCalledWith('POST', '/intent-os/query', {
      body: {
        prompt: 'Compare top 3 products this month',
        context_id: 'ctx-123',
        investigation_track: 'products',
      },
    })
  })

  it('uses track-appropriate illustrative placeholders, renders structured Query blocks, and sets status role while loading', () => {
    expect(getTrackPlaceholder('auto')).toBe(INTENT_PROMPT_PLACEHOLDER)
    expect(getTrackPlaceholder('products')).toContain('Compare top 3 products')
    expect(getTrackPlaceholder('orders')).toContain('order activity')
    expect(getTrackPlaceholder('payments')).toContain('failed or retried payments')
    expect(getTrackPlaceholder('fulfillment')).toContain('awaiting shipment')

    const loadingHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={true}
        errorMessage={null}
        data={null}
        selectedTrack="payments"
        messages={[
          {
            message_id: 'u1',
            sequence: 1,
            role: 'user',
            prompt: 'Show failed payments this month',
            created_at: '2026-12-06T22:00:00Z',
          },
        ]}
      />
    )
    expect(loadingHtml).toContain('role="status"')
    expect(loadingHtml).toContain('Your request')
    expect(loadingHtml).toContain('justify-end')
    expect(loadingHtml).toContain('Show failed payments this month')
    expect(loadingHtml).toContain('Analyzing...')
    expect(loadingHtml).toContain(getTrackPlaceholder('payments'))
    expect(loadingHtml).not.toContain('History</button><span')

    // Preserves failed queries across conversation switching without duplicates
    const persisted = [
      {
        message_id: 'm1',
        sequence: 1,
        role: 'user' as const,
        prompt: 'Show unfulfilled orders',
        created_at: '2026-12-06T22:00:00Z',
      },
    ]
    const failed = [
      {
        message_id: 'local-failed-user-1',
        sequence: 2,
        role: 'user' as const,
        prompt: 'Compare top products last week',
        created_at: '2026-12-06T22:01:00Z',
      },
      {
        message_id: 'local-failed-assistant-1',
        sequence: 3,
        role: 'assistant' as const,
        response: {
          intent: 'failed_query' as const,
          category: 'business_rule' as const,
          title: 'Request could not be completed',
          message: "I can't filter by that date range yet.",
          original_prompt: 'Compare top products last week',
          change_status: 'no_changes_confirmed' as const,
          allow_edit_and_retry: true,
          suggestions: [{ label: 'Compare top 3 products', prompt: 'Compare top 3 products this month' }],
        },
        created_at: '2026-12-06T22:01:01Z',
      },
    ]
    const merged = mergePersistedAndFailedMessages(persisted, failed)
    expect(merged).toHaveLength(3)
    expect(mergePersistedAndFailedMessages(merged, failed)).toHaveLength(3)
  })

  it('never exposes internal clarification codes in ClarificationResults and renders actionable track-switch option', () => {
    const html = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={{
          intent: 'clarification_required',
          status: 'clarification_required',
          code: 'ambiguous_intent',
          question:
            'Your query appears to be about Orders, while the active investigation track is Products.',
          missing_fields: ['investigation_track'],
          possible_interpretations: [
            {
              intent: 'investigate_orders',
              label: 'Switch to Orders',
              description: 'Switch to the Orders track and run this request.',
              example_prompt: 'Orders left to deliver.',
            },
            {
              intent: 'compare_top_products',
              label: 'Stay in Products Track',
              description: 'Continue investigating products within the selected track.',
              example_prompt: 'Compare top 3 products this month by revenue and units sold.',
            },
          ],
          suggested_prompts: ['Compare top 3 products this month by revenue and units sold.'],
          authorization_context: {
            spree_auth_mode: 'user_jwt',
            per_user_rbac_propagated: true,
          },
        }}
        selectedTrack="products"
      />
    )

    expect(html).toContain('Clarification Needed')
    expect(html).toContain('Switch to Orders')
    expect(html).toContain('Stay in Products Track')
    expect(html).not.toContain('ambiguous_intent')
  })

  it('formats reporting periods and cutoffs in the configured store timezone without exposing raw ISO timestamps', () => {
    expect(formatReportingPreset('month_to_date')).toBe('Month to date')
    expect(
      formatReportingPeriodRange(
        '2026-12-01T00:00:00.000Z',
        '2026-12-03T23:59:59Z',
        'UTC'
      )
    ).toBe('December 1–3, 2026')

    // In Asia/Kolkata (+05:30), 2026-12-06T20:25:00Z is December 7, 2026 at 1:55 AM
    const istPeriod = formatReportingPeriodRange(
      '2026-12-01T00:00:00.000Z',
      '2026-12-06T20:25:00.000Z',
      'Asia/Kolkata'
    )
    expect(istPeriod).toBe('December 1–7, 2026')

    const istCutoff = formatReportCutoffTimestamp('2026-12-06T20:25:00.000Z', 'Asia/Kolkata')
    expect(istCutoff).toContain('December 7, 2026')
    expect(istCutoff).toContain('1:55 AM')
  })

  it('renders IntentOS-branded login shell and locale copy without Spree branding', () => {
    const authHtml = renderToStaticMarkup(
      <IntentOsAuthShell>
        <div>Sign in form</div>
      </IntentOsAuthShell>
    )

    expect(authHtml).toContain('IntentOS')
    expect(authHtml).toContain('IntentOS Operations Intelligence')
    expect(authHtml).toContain('Connected commerce intelligence, built for operators.')
    expect(authHtml).toContain('Sign in form')
    expect(authHtml.toLowerCase()).not.toContain('spree')

    expect(enLocale.admin.auth.login.title).toBe('Sign in to IntentOS')
    expect(enLocale.admin.auth.login.subtitle).not.toMatch(/spree/i)
  })

  it('renders a fresh welcome workspace when New Conversation resets active state without auto-submitting', () => {
    const freshHtml = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        activeContextId={null}
        selectedTrack="auto"
        messages={[]}
        onNewConversation={() => {}}
      />
    )

    expect(freshHtml).toContain('Welcome to IntentOS.')
    expect(freshHtml).toContain('New Conversation')
    expect(freshHtml).not.toContain('Close active conversation')
    expect(freshHtml).toContain('Auto')
    expect(freshHtml).not.toContain('Top Ranked Products')
  })
})
