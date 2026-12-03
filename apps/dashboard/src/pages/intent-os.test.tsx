import { SpreeError } from '@spree/admin-sdk'
import { adminClient } from '@spree/dashboard-core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_INTENT_PROMPT,
  executeIntentOsQuery,
  formatIntentOsError,
  type ProductIntelligenceResponse,
  validateIntentPrompt,
} from '../hooks/use-intent-os-query'
import { INTENT_PROMPT_PLACEHOLDER, IntentOsPage, IntentOsView } from './intent-os'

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

    expect(emptyHtml).toContain('IntentOS — Product Intelligence')
    expect(emptyHtml).toContain('Ready for your question')
    expect(emptyHtml).toContain('value=""')
    expect(emptyHtml).toContain(`placeholder="${INTENT_PROMPT_PLACEHOLDER}"`)
    expect(emptyHtml).toContain('disabled=""')
    expect(emptyHtml).not.toContain('Top Ranked Products')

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

    expect(html).toContain('value=""')
    expect(html).toContain(`placeholder="${INTENT_PROMPT_PLACEHOLDER}"`)
    expect(html).toContain('disabled=""')
  })

  it('calls adminClient.request with POST /intent-os/query and renders returned ranking', async () => {
    const requestSpy = vi.spyOn(adminClient, 'request').mockResolvedValue(SAMPLE_RESPONSE)

    const result = await executeIntentOsQuery(`  ${DEFAULT_INTENT_PROMPT}  `)
    expect(requestSpy).toHaveBeenCalledWith('POST', '/intent-os/query', {
      body: { prompt: DEFAULT_INTENT_PROMPT },
    })
    expect(result.products).toHaveLength(3)

    const html = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={false} errorMessage={null} data={result} />
    )

    expect(html).toContain('Top Ranked Products')
    expect(html).toContain('month_to_date')
    expect(html).toContain('INR')
    expect(html).toContain('Automatic Espresso Machine')
    expect(html).toContain('₹74,799.00')
    expect(html).toContain('₹224,397.00')
    expect(html).toContain('24.59%')
    expect(html).toContain('Semi-Automatic Espresso Machine')
    expect(html).toContain('High Speed Blender 2.0L')
    expect(html).toContain('Methodology &amp; Explanatory Metadata')
    expect(html).toContain('Per-user RBAC: Enforced')
  })

  it('renders pending state and disables submission while loading', () => {
    const html = renderToStaticMarkup(
      <IntentOsView prompt={DEFAULT_INTENT_PROMPT} isPending={true} errorMessage={null} data={null} />
    )

    expect(html).toContain('Analyzing...')
    expect(html).toContain('Calculating product rankings...')
    expect(html).toContain('disabled=""')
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
})
