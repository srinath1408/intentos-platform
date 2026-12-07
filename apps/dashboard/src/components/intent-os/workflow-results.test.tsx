import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { type WorkflowExecutionResponse } from '../../hooks/use-intent-os-query'
import { IntentOsView } from '../../pages/intent-os'

const BASE_WORKFLOW_RESPONSE: WorkflowExecutionResponse = {
  intent: 'execute_workflow',
  workflow_run_id: 'wf_run_001',
  workflow_type: 'prioritized_fulfillment_plan',
  status: 'completed',
  period: { preset: 'month_to_date', timezone: 'UTC' },
  currency: 'INR',
  steps: [
    {
      step_id: 'find_high_value_unfulfilled',
      operation: 'orders.filter_high_value_unfulfilled',
      status: 'completed',
      depends_on: [],
      required_permissions: ['read_orders'],
      started_at: '2026-12-05T10:00:00.000Z',
      completed_at: '2026-12-05T10:00:00.120Z',
      duration_ms: 120,
      summary: 'Completed orders.filter_high_value_unfulfilled.',
    },
    {
      step_id: 'verify_payment_readiness',
      operation: 'payments.verify_order_readiness',
      status: 'completed',
      depends_on: ['find_high_value_unfulfilled'],
      required_permissions: ['read_orders', 'read_payments'],
      started_at: '2026-12-05T10:00:00.120Z',
      completed_at: '2026-12-05T10:00:00.200Z',
      duration_ms: 80,
      summary: 'Completed payments.verify_order_readiness.',
    },
    {
      step_id: 'check_stock_readiness',
      operation: 'stock.check_levels',
      status: 'completed',
      depends_on: ['find_high_value_unfulfilled'],
      required_permissions: ['read_stock'],
      started_at: '2026-12-05T10:00:00.200Z',
      completed_at: '2026-12-05T10:00:00.250Z',
      duration_ms: 50,
      summary: 'Completed stock.check_levels.',
    },
    {
      step_id: 'build_fulfillment_plan',
      operation: 'fulfillment.prioritize_plan',
      status: 'completed',
      depends_on: ['find_high_value_unfulfilled', 'verify_payment_readiness', 'check_stock_readiness'],
      required_permissions: [],
      started_at: '2026-12-05T10:00:00.250Z',
      completed_at: '2026-12-05T10:00:00.260Z',
      duration_ms: 10,
      summary: 'Completed fulfillment.prioritize_plan.',
    },
  ],
  result: {
    plan_items: [
      {
        priority_rank: 1,
        order_number: 'R1076',
        total: 12764,
        currency: 'INR',
        created_at: '2026-12-01T19:17:40Z',
        fulfillment_status: 'unfulfilled',
        payment_status: 'paid',
        payment_ready: true,
        payment_readiness: 'paid',
        stock_status: 'in_stock',
        items: [{ name: 'Espresso Machine', quantity: 1, variant_id: 'var_1', available_units: 12 }],
      },
      {
        priority_rank: 2,
        order_number: 'R1074',
        total: 12754,
        currency: 'INR',
        created_at: '2026-12-01T19:17:28Z',
        fulfillment_status: 'unfulfilled',
        payment_status: 'paid',
        payment_ready: false,
        payment_readiness: 'unpaid_or_failed',
        stock_status: 'out_of_stock',
        items: [{ name: 'Grinder', quantity: 2, variant_id: 'var_2', available_units: 0 }],
      },
    ],
    total_orders_in_plan: 2,
    currencies_present: ['INR'],
    coverage: {
      truncated: false,
      orders_scanned: 2,
      maximum_orders: 250,
      total_matching_orders: 2,
      coverage_warning: null,
    },
    warnings: [],
  },
  explanation: ['Executed workflow "prioritized_fulfillment_plan" (completed) across 4 step(s).'],
  limitations: ['All workflow steps in Phase 6B are read-only.'],
  authorization_context: { spree_auth_mode: 'user_jwt', per_user_rbac_propagated: true },
}

describe('WorkflowResults in IntentOsView', () => {
  it('renders completed workflow, step order, durations, stock statuses, and isolation', () => {
    const html = renderToStaticMarkup(
      <IntentOsView
        prompt="Find unfulfilled orders worth more than ₹5,000 and prepare a prioritized fulfillment plan."
        isPending={false}
        errorMessage={null}
        data={BASE_WORKFLOW_RESPONSE}
      />
    )

    expect(html).toContain('Workflow: Prioritized Fulfillment Plan')
    expect(html).toContain('wf_run_001')
    expect(html).toContain('Completed')
    expect(html).toContain('Find high-value unfulfilled orders')
    expect(html).toContain('120ms')
    expect(html).toContain('Priority #1')
    expect(html).toContain('R1076')
    expect(html).toContain('Payment ready (paid)')
    expect(html).toContain('Stock: In stock')
    expect(html).toContain('Stock: Out of stock')
    expect(html).toContain('Available units: 12')
    expect(html).not.toContain('Top Ranked Products')
    expect(html).not.toContain('Chronological Payment Attempts')
  })

  it('renders partial status when optional stock step fails and distinguishes unknown/unavailable', () => {
    const partialResponse: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      status: 'partial',
      steps: [
        BASE_WORKFLOW_RESPONSE.steps[0]!,
        {
          ...BASE_WORKFLOW_RESPONSE.steps[1]!,
          status: 'running',
        },
        {
          ...BASE_WORKFLOW_RESPONSE.steps[2]!,
          status: 'failed',
          duration_ms: 15,
          summary: 'Failed stock.check_levels: Insufficient Spree permissions',
          error: { status_code: 403, code: 'spree_api_error', message: 'Insufficient Spree permissions' },
        },
        BASE_WORKFLOW_RESPONSE.steps[3]!,
      ],
      result: {
        ...BASE_WORKFLOW_RESPONSE.result!,
        plan_items: [
          {
            ...BASE_WORKFLOW_RESPONSE.result!.plan_items[0]!,
            payment_ready: null,
            payment_readiness: 'unknown_unverified',
            stock_status: 'unknown',
            items: [{ name: 'Espresso Machine', quantity: 1, variant_id: 'var_1', available_units: null }],
          },
          {
            ...BASE_WORKFLOW_RESPONSE.result!.plan_items[1]!,
            stock_status: 'unavailable',
          },
        ],
      },
    }

    const html = renderToStaticMarkup(
      <IntentOsView prompt="Prepare fulfillment plan" isPending={false} errorMessage={null} data={partialResponse} />
    )

    expect(html).toContain('Partial results available')
    expect(html).toContain('Partial results')
    expect(html).toContain('Unavailable')
    expect(html).toContain('Permission to view this data is unavailable')
    expect(html).toContain('Payment readiness unknown')
    expect(html).toContain('Stock: Unknown')
    expect(html).toContain('Stock: Unavailable')
    expect(html).toContain('Available units: unknown')
    expect(html).not.toContain('Workflow failed')
  })

  it('renders failed workflow without fabricating plan when required order step fails', () => {
    const failedResponse: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      status: 'failed',
      steps: [
        {
          ...BASE_WORKFLOW_RESPONSE.steps[0]!,
          status: 'failed',
          error: { status_code: 403, code: 'spree_api_error', message: 'Insufficient Spree permissions' },
        },
        { ...BASE_WORKFLOW_RESPONSE.steps[1]!, status: 'skipped', duration_ms: null },
        { ...BASE_WORKFLOW_RESPONSE.steps[2]!, status: 'skipped', duration_ms: null },
        { ...BASE_WORKFLOW_RESPONSE.steps[3]!, status: 'skipped', duration_ms: null },
      ],
      result: null,
    }

    const html = renderToStaticMarkup(
      <IntentOsView prompt="Prepare fulfillment plan" isPending={false} errorMessage={null} data={failedResponse} />
    )

    expect(html).toContain('Workflow failed')
    expect(html).toContain('Skipped')
    expect(html).not.toContain('Priority #1')
  })

  it('renders blocked step status distinctly from failed and skipped', () => {
    const blockedResponse: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      status: 'failed',
      steps: [
        {
          ...BASE_WORKFLOW_RESPONSE.steps[0]!,
          status: 'failed',
          error: { status_code: 403, code: 'spree_api_error', message: 'Insufficient Spree permissions' },
        },
        {
          ...BASE_WORKFLOW_RESPONSE.steps[1]!,
          status: 'blocked',
          duration_ms: null,
          summary: 'Blocked because a required dependency failed.',
        },
        {
          ...BASE_WORKFLOW_RESPONSE.steps[2]!,
          status: 'skipped',
          duration_ms: null,
          summary: 'Skipped because the workflow was aborted.',
        },
      ],
      result: null,
    }

    const html = renderToStaticMarkup(
      <IntentOsView prompt="Prepare fulfillment plan" isPending={false} errorMessage={null} data={blockedResponse} />
    )

    expect(html).toContain('Failed')
    expect(html).toContain('Blocked')
    expect(html).toContain('Skipped')
  })

  it('renders empty matching orders and truncation warnings cleanly', () => {
    const emptyTruncated: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      result: {
        plan_items: [],
        total_orders_in_plan: 0,
        currencies_present: [],
        coverage: {
          truncated: true,
          orders_scanned: 250,
          maximum_orders: 250,
          total_matching_orders: 310,
          coverage_warning: 'Results truncated: scanned 250 of 310 matching orders (maximum scan cap: 250).',
        },
        warnings: ['Results truncated'],
      },
    }

    const html = renderToStaticMarkup(
      <IntentOsView prompt="Prepare fulfillment plan" isPending={false} errorMessage={null} data={emptyTruncated} />
    )

    expect(html).toContain('Partial order coverage')
    expect(html).toContain('scanned 250 of 310 matching orders')
    expect(html).toContain('No unfulfilled orders matched the workflow threshold and period.')
  })

  it('preserves valid plan items and marks unknown fields when payment, stock, or both optional enrichments are unavailable', () => {
    const paymentUnavailable: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      status: 'partial',
      steps: [
        BASE_WORKFLOW_RESPONSE.steps[0]!,
        {
          ...BASE_WORKFLOW_RESPONSE.steps[1]!,
          status: 'failed',
          error: { status_code: 403, code: 'spree_api_error', message: 'Forbidden' },
        },
        BASE_WORKFLOW_RESPONSE.steps[2]!,
        BASE_WORKFLOW_RESPONSE.steps[3]!,
      ],
      result: {
        ...BASE_WORKFLOW_RESPONSE.result!,
        plan_items: [
          {
            ...BASE_WORKFLOW_RESPONSE.result!.plan_items[0]!,
            payment_ready: null,
            payment_readiness: 'unknown_unverified',
          },
        ],
      },
    }

    const paymentHtml = renderToStaticMarkup(
      <IntentOsView prompt="Build a prioritized fulfilment plan" isPending={false} errorMessage={null} data={paymentUnavailable} />
    )
    expect(paymentHtml).toContain('Partial results available')
    expect(paymentHtml).toContain('R1076')
    expect(paymentHtml).toContain('Payment readiness unknown')
    expect(paymentHtml).toContain('Stock: In stock')
    expect(paymentHtml).toContain('Unavailable')

    const bothUnavailable: WorkflowExecutionResponse = {
      ...BASE_WORKFLOW_RESPONSE,
      status: 'partial',
      steps: [
        BASE_WORKFLOW_RESPONSE.steps[0]!,
        {
          ...BASE_WORKFLOW_RESPONSE.steps[1]!,
          status: 'failed',
          error: { status_code: 403, code: 'spree_api_error', message: 'Forbidden' },
        },
        {
          ...BASE_WORKFLOW_RESPONSE.steps[2]!,
          status: 'failed',
          error: { status_code: 403, code: 'spree_api_error', message: 'Forbidden' },
        },
        BASE_WORKFLOW_RESPONSE.steps[3]!,
      ],
      result: {
        ...BASE_WORKFLOW_RESPONSE.result!,
        plan_items: [
          {
            ...BASE_WORKFLOW_RESPONSE.result!.plan_items[0]!,
            payment_ready: null,
            payment_readiness: 'unknown_unverified',
            stock_status: 'unknown',
          },
        ],
      },
    }

    const bothHtml = renderToStaticMarkup(
      <IntentOsView prompt="Build a prioritized fulfilment plan" isPending={false} errorMessage={null} data={bothUnavailable} />
    )
    expect(bothHtml).toContain('Partial results available')
    expect(bothHtml).toContain('R1076')
    expect(bothHtml).toContain('Payment readiness unknown')
    expect(bothHtml).toContain('Stock: Unknown')
    expect(bothHtml).toContain('verify payment readiness and check inventory stock availability')
  })

  it('formats period presets and timestamps in business-friendly language using the store timezone', () => {
    const html = renderToStaticMarkup(
      <IntentOsView
        prompt="Build a prioritized fulfilment plan"
        isPending={false}
        errorMessage={null}
        data={{
          ...BASE_WORKFLOW_RESPONSE,
          period: { preset: 'month_to_date', timezone: 'Asia/Kolkata' },
        }}
      />
    )

    expect(html).toContain('This Month')
    expect(html).not.toContain('month_to_date')
    expect(html).not.toContain('2026-12-01T19:17:40Z')
    expect(html).toContain('December 2, 2026')
  })
})
