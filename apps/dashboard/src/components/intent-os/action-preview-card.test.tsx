import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ActionExecutionCard, ActionPreviewCard } from './action-preview-card'
import { IntentOsView } from '../../pages/intent-os'
import type { ActionExecutionResponse, ActionPreviewResponse } from '../../hooks/use-intent-os-query'

const SAMPLE_PREVIEW: ActionPreviewResponse = {
  intent: 'action_preview',
  action_id: 'act_123',
  action_type: 'fulfill_order',
  status: 'pending_confirmation',
  payload_hash: 'hash_abc',
  expires_at: '2026-12-06T22:00:00Z',
  target: {
    order_id: 'or_1072',
    order_number: 'R1072',
    order_status: 'placed',
    payment_status: 'paid',
    fulfillment_status: 'unfulfilled',
    currency: 'INR',
    total: 1500,
    fulfillment_id: 'ful_1',
    fulfillment_number: 'F1',
  },
  proposed_changes: {
    summary: 'Fulfill/ship fulfillment F1 on order R1072.',
    operation: 'orders.fulfill_shipment',
    endpoint: 'PATCH /api/v3/admin/orders/or_1072/fulfillments/ful_1/fulfill',
    parameters: { order_id: 'or_1072', fulfillment_id: 'ful_1' },
    financial_impact_warning: null,
  },
  preconditions: {
    preliminary_permission_check: {
      checked: true,
      allowed: true,
      required_permissions: ['write_fulfillments'],
      missing_permissions: [],
      note: 'Preliminary permission_keys check passed.',
    },
    business_rules: [
      {
        rule: 'order_not_canceled',
        passed: true,
        message: 'Order R1072 is active (placed).',
      },
      {
        rule: 'pending_fulfillment_available',
        passed: true,
        message: 'Fulfillment F1 is in "pending" state.',
      },
      {
        rule: 'payment_ready',
        passed: true,
        message: 'Order payment status is "paid".',
      },
    ],
  },
  before_state: { order_status: 'placed', fulfillment_status: 'unfulfilled' },
  explanation: ['Prepared read-only preview.'],
  limitations: ['Spree Admin API authorization is enforced authoritatively at execution time.'],
  authorization_context: {
    spree_auth_mode: 'user_jwt',
    per_user_rbac_propagated: true,
  },
}

const SAMPLE_EXECUTION: ActionExecutionResponse = {
  intent: 'action_execution',
  action_id: 'act_123',
  workflow_run_id: 'wf_456',
  action_type: 'fulfill_order',
  status: 'completed',
  target: SAMPLE_PREVIEW.target,
  steps: [
    {
      step_id: 'fulfill_order_step',
      operation: 'orders.fulfill_shipment',
      status: 'completed',
      depends_on: [],
      required_permissions: ['write_fulfillments'],
      started_at: '2026-12-06T21:00:00Z',
      completed_at: '2026-12-06T21:00:01Z',
      duration_ms: 1000,
      summary: 'Completed orders.fulfill_shipment.',
    },
  ],
  verification: {
    verified: true,
    checked_at: '2026-12-06T21:00:02Z',
    reconciled_uncertain: false,
    before_state: { order_status: 'placed', fulfillment_status: 'unfulfilled' },
    after_state: { order_status: 'placed', fulfillment_status: 'fulfilled' },
    summary: 'Verified fulfillment F1 is now "shipped".',
  },
  explanation: ['Verified fulfillment F1 is now "shipped".'],
  limitations: [],
  authorization_context: {
    spree_auth_mode: 'user_jwt',
    per_user_rbac_propagated: true,
  },
}

describe('ActionPreviewCard & ActionExecutionCard', () => {
  it('renders business-first preview with collapsed details and hides raw technical metadata', () => {
    const html = renderToStaticMarkup(
      <ActionPreviewCard data={SAMPLE_PREVIEW} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )

    expect(html).toContain('Fulfill &amp; Ship Order')
    expect(html).toContain('Order R1072')
    expect(html).toContain('Awaiting confirmation')
    expect(html).toContain('Payment received')
    expect(html).toContain('Order is awaiting fulfillment')
    expect(html).toContain('View details')
    expect(html).toContain('aria-expanded="false"')

    // Technical details are hidden by default
    expect(html).not.toContain('PATCH /api/v3/admin/')
    expect(html).not.toContain('orders.fulfill_shipment')
    expect(html).not.toContain('act_123')
    expect(html).not.toContain('write_fulfillments')
  })

  it('shows business-friendly permission message and disables Confirm & Execute when permission is missing', () => {
    const blockedPreview: ActionPreviewResponse = {
      ...SAMPLE_PREVIEW,
      preconditions: {
        ...SAMPLE_PREVIEW.preconditions,
        preliminary_permission_check: {
          checked: true,
          allowed: false,
          required_permissions: ['write_fulfillments'],
          missing_permissions: ['write_fulfillments'],
          note: 'Preliminary permission_keys check indicates missing permission(s): write_fulfillments.',
        },
      },
    }

    const html = renderToStaticMarkup(
      <ActionPreviewCard data={blockedPreview} onConfirm={vi.fn()} onCancel={vi.fn()} />
    )

    expect(html).toContain(
      'Your account may not have permission to ship this order. Contact your store administrator.'
    )
    expect(html).not.toContain('permission_keys')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirm &amp; Execute<\/button>/)
  })

  it('keeps Confirm and Cancel loading states independent while disabling both buttons', () => {
    const confirmingHtml = renderToStaticMarkup(
      <ActionPreviewCard
        data={SAMPLE_PREVIEW}
        isConfirming={true}
        isCancelling={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    expect(confirmingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Executing\.\.\.<\/button>/)
    expect(confirmingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Cancel<\/button>/)
    expect(confirmingHtml).not.toContain('Cancelling...')

    const cancellingHtml = renderToStaticMarkup(
      <ActionPreviewCard
        data={SAMPLE_PREVIEW}
        isConfirming={false}
        isCancelling={true}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    expect(cancellingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Confirm &amp; Execute<\/button>/)
    expect(cancellingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Cancelling\.\.\.<\/button>/)
    expect(cancellingHtml).not.toContain('Executing...')
  })

  it('hides confirm/cancel buttons once resolved', () => {
    const html = renderToStaticMarkup(
      <ActionPreviewCard
        data={SAMPLE_PREVIEW}
        resolvedStatus="completed"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    )

    expect(html).toContain('Completed')
    expect(html).not.toContain('Confirm &amp; Execute')
  })

  it('renders business-friendly verified outcomes and never claims success when unverified', () => {
    const fulfilledHtml = renderToStaticMarkup(<ActionExecutionCard data={SAMPLE_EXECUTION} />)
    expect(fulfilledHtml).toContain('Order successfully fulfilled')
    expect(fulfilledHtml).toContain('Completed')
    expect(fulfilledHtml).toContain('Unfulfilled → Fulfilled')

    const canceledHtml = renderToStaticMarkup(
      <ActionExecutionCard
        data={{
          ...SAMPLE_EXECUTION,
          status: 'canceled',
          verification: { ...SAMPLE_EXECUTION.verification, verified: false, after_state: null },
        }}
      />
    )
    expect(canceledHtml).toContain('Action cancelled')
    expect(canceledHtml).toContain('No changes were made to order R1072.')

    const unverifiedHtml = renderToStaticMarkup(
      <ActionExecutionCard
        data={{
          ...SAMPLE_EXECUTION,
          status: 'completed',
          verification: { ...SAMPLE_EXECUTION.verification, verified: false },
        }}
      />
    )
    expect(unverifiedHtml).toContain('Verification required')
    expect(unverifiedHtml).toContain(
      'We couldn&#x27;t verify whether the change was applied. Please review the order before trying again.'
    )
    expect(unverifiedHtml).not.toContain('Order successfully fulfilled')
  })

  it('renders query error alert immediately above the sticky composer when conversation has messages and preserves failed prompt', () => {
    const html = renderToStaticMarkup(
      <IntentOsView
        prompt="Capture payment for order R1072"
        isPending={false}
        errorMessage="No capturable payment was found on this order."
        data={null}
        messages={[
          {
            message_id: 'm1',
            sequence: 1,
            role: 'user',
            prompt: 'Fulfill order R1072',
            created_at: '2026-12-06T22:00:00Z',
          },
          {
            message_id: 'm2',
            sequence: 2,
            role: 'assistant',
            response: SAMPLE_PREVIEW,
            created_at: '2026-12-06T22:00:01Z',
          },
        ]}
      />
    )

    const businessErrorText =
      'This order has already been paid or has no authorized payment available to capture.'
    const messagesIdx = html.indexOf('Fulfill order R1072')
    const errorIdx = html.indexOf(businessErrorText)
    const formIdx = html.indexOf('<form')

    expect(messagesIdx).toBeGreaterThan(-1)
    expect(errorIdx).toBeGreaterThan(messagesIdx)
    expect(formIdx).toBeGreaterThan(errorIdx)
    expect(html).toContain('Capture payment for order R1072')
  })
})
