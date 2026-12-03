import { SpreeError } from '@spree/admin-sdk'
import { adminClient } from '@spree/dashboard-core'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  executePaymentInvestigationQuery,
  formatIntentOsError,
  type PaymentInvestigationResponse,
  type ProductIntelligenceResponse,
} from '../hooks/use-intent-os-query'
import {
  IntentOsPaymentsView,
  PAYMENT_EXAMPLE_PROMPTS,
  PAYMENT_PROMPT_PLACEHOLDER,
} from './intent-os-payments'

const ORDER_LOOKUP_RESPONSE: PaymentInvestigationResponse = {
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
      attempts: [
        {
          payment_number: 'R1072-P1',
          status: 'failed',
          amount: 5534,
          captured_amount: 0,
          currency: 'INR',
          payment_method_name: 'Credit Card',
          card: { brand: 'unknown', last4: '4242' },
          diagnostics: {
            response_code: null,
            avs_response: null,
            cvv_response_code: null,
            cvv_response_message: null,
            diagnostics_available: false,
            note: 'No gateway failure reason or diagnostic code was recorded by Spree.',
          },
          created_at: '2026-12-01T19:17:19Z',
          updated_at: '2026-12-01T19:17:20Z',
        },
        {
          payment_number: 'R1072-P2',
          status: 'completed',
          amount: 5534,
          captured_amount: 5534,
          currency: 'INR',
          payment_method_name: 'Credit Card',
          card: { brand: 'unknown', last4: '1111' },
          diagnostics: {
            response_code: 'BGS-ba39641c373a',
            avs_response: 'M',
            cvv_response_code: null,
            cvv_response_message: null,
            diagnostics_available: true,
            note: null,
          },
          created_at: '2026-12-01T19:17:21Z',
          updated_at: '2026-12-01T19:17:23Z',
        },
      ],
    },
  ],
  explanation: ['Inspected order R1072 with 2 payment attempt(s).'],
  limitations: ['Cart-only failed checkout attempts without an order are not exposed via Admin API v3.'],
  authorization_context: {
    spree_auth_mode: 'user_jwt',
    per_user_rbac_propagated: true,
  },
}

const LIST_RESPONSE: PaymentInvestigationResponse = {
  ...ORDER_LOOKUP_RESPONSE,
  mode: 'failed_or_retried_orders',
  period: {
    preset: 'month_to_date',
    start: '2026-12-01T00:00:00Z',
    end: '2026-12-03T23:59:59Z',
    timezone: 'UTC',
  },
  coverage: {
    truncated: true,
    orders_scanned: 250,
    maximum_orders: 250,
    total_matching_orders: 310,
    coverage_warning: 'Results truncated: scanned 250 of 310 matching orders (maximum scan cap: 250).',
  },
  currency: 'MIXED',
  currencies_present: ['INR', 'USD'],
  summary: {
    orders_evaluated: 250,
    unique_affected_orders: 2,
    recovered_orders_count: 1,
    unresolved_failed_orders_count: 0,
    canceled_voided_orders_count: 1,
    total_payment_attempts: 3,
    completed_attempts_count: 1,
    failed_attempts_count: 1,
    voided_attempts_count: 1,
  },
  orders: [
    ORDER_LOOKUP_RESPONSE.orders[0]!,
    {
      order_number: 'R1067',
      order_status: 'canceled',
      payment_status: 'none',
      outcome: 'canceled_voided',
      currency: 'USD',
      total: 3414,
      payment_total: 0,
      attempts_count: 1,
      failed_attempts_count: 0,
      voided_attempts_count: 1,
      completed_attempts_count: 0,
      created_at: '2026-12-01T19:16:39Z',
      canceled_at: '2026-12-01T19:16:45Z',
      attempts: [],
    },
  ],
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('IntentOS Payment Investigation Dashboard', () => {
  it('renders empty input, placeholder, example prompts, and disabled submit initially', () => {
    const html = renderToStaticMarkup(
      <IntentOsPaymentsView prompt="" isPending={false} errorMessage={null} data={null} />
    )

    expect(html).toContain('IntentOS — Payment Investigation')
    expect(html).toContain('Ready to investigate payments')
    expect(html).toContain('value=""')
    expect(html).toContain(`placeholder="${PAYMENT_PROMPT_PLACEHOLDER}"`)
    expect(html).toContain('disabled=""')
    for (const example of PAYMENT_EXAMPLE_PROMPTS) {
      expect(html).toContain(example)
    }
  })

  it('renders loading skeletons and error alerts', () => {
    const loadingHtml = renderToStaticMarkup(
      <IntentOsPaymentsView prompt="Investigate order R1072" isPending={true} errorMessage={null} data={null} />
    )
    expect(loadingHtml).toContain('Investigating payment history...')

    const errorHtml = renderToStaticMarkup(
      <IntentOsPaymentsView
        prompt="Refund order R1072"
        isPending={false}
        errorMessage="Unsupported request."
        data={null}
      />
    )
    expect(errorHtml).toContain('Unable to investigate payments')
    expect(errorHtml).toContain('Unsupported request.')
  })

  it('renders order_lookup with expanded chronological attempts, safe card info, and actual diagnostics', () => {
    const html = renderToStaticMarkup(
      <IntentOsPaymentsView
        prompt="Investigate order R1072"
        isPending={false}
        errorMessage={null}
        data={ORDER_LOOKUP_RESPONSE}
        expandedOrders={['R1072']}
      />
    )

    expect(html).toContain('Order Lookup')
    expect(html).toContain('R1072')
    expect(html).toContain('Recovered payment')
    expect(html).toContain('Chronological Payment Attempts')
    expect(html).toContain('R1072-P1')
    expect(html).toContain('R1072-P2')
    expect(html).toContain('****4242')
    expect(html).toContain('****1111')
    expect(html).toContain('No gateway failure reason or diagnostic code was recorded by Spree.')
    expect(html).toContain('BGS-ba39641c373a')
  })

  it('renders truncation and mixed-currency warnings, outcome filter, and canceled/voided badges', () => {
    const html = renderToStaticMarkup(
      <IntentOsPaymentsView
        prompt="Find orders with failed or retried payments this month"
        isPending={false}
        errorMessage={null}
        data={LIST_RESPONSE}
        outcomeFilter="canceled_voided"
      />
    )

    expect(html).toContain('Partial order coverage')
    expect(html).toContain('scanned 250 of 310 matching orders')
    expect(html).toContain('Multiple currencies detected')
    expect(html).toContain('INR, USD')
    expect(html).toContain('Investigated Orders (1)')
    expect(html).toContain('R1067')
    expect(html).toContain('Canceled / voided')
    expect(html).not.toContain('Recovered payment')
  })

  it('renders summary mode and empty-orders state distinctly', () => {
    const summaryHtml = renderToStaticMarkup(
      <IntentOsPaymentsView
        prompt="Summarize payment outcomes this month"
        isPending={false}
        errorMessage={null}
        data={{ ...LIST_RESPONSE, mode: 'summary', orders: [] }}
      />
    )
    expect(summaryHtml).toContain('Payment Summary')
    expect(summaryHtml).toContain('Summary mode aggregates payment outcomes across 250 evaluated order(s)')

    const emptyOrdersHtml = renderToStaticMarkup(
      <IntentOsPaymentsView
        prompt="Find orders with failed or retried payments this month"
        isPending={false}
        errorMessage={null}
        data={{ ...LIST_RESPONSE, mode: 'failed_or_retried_orders', orders: [] }}
      />
    )
    expect(emptyOrdersHtml).toContain('No matching orders with failed, retried, or voided payments were found')
  })

  it('calls POST /intent-os/query via adminClient, rejects product responses, and formats 401/403 errors', async () => {
    const requestSpy = vi
      .spyOn(adminClient, 'request')
      .mockResolvedValueOnce(ORDER_LOOKUP_RESPONSE)
      .mockResolvedValueOnce({ intent: 'compare_top_products' } as unknown as ProductIntelligenceResponse)

    const result = await executePaymentInvestigationQuery('Investigate order R1072')
    expect(result.intent).toBe('investigate_payments')
    expect(requestSpy).toHaveBeenCalledWith('POST', '/intent-os/query', {
      body: { prompt: 'Investigate order R1072' },
    })

    await expect(executePaymentInvestigationQuery('Top 3 products this month')).rejects.toThrow(
      'interpreted as Product Intelligence'
    )

    expect(
      formatIntentOsError(
        new SpreeError({ error: { code: 'spree_api_error', message: 'Unauthorized' } }, 401),
        'payments'
      )
    ).toContain('sign in again')
    expect(
      formatIntentOsError(
        new SpreeError({ error: { code: 'spree_api_error', message: 'Forbidden' } }, 403),
        'payments'
      )
    ).toContain('investigate orders or payments')
  })
})
