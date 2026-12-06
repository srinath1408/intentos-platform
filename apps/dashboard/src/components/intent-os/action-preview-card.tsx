import { useState } from 'react'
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
} from '@spree/dashboard-ui'
import { AlertTriangleIcon, CheckCircle2Icon, ClockIcon } from '@spree/dashboard-ui/icons'
import type { ActionExecutionResponse, ActionPreviewResponse } from '../../hooks/use-intent-os-query'

type ActionType = ActionPreviewResponse['action_type']
type DisplayStatus = ActionPreviewResponse['status'] | ActionExecutionResponse['status']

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

function formatActionLabel(actionType: ActionType): string {
  switch (actionType) {
    case 'fulfill_order':
      return 'Fulfill & Ship Order'
    case 'capture_payment':
      return 'Capture Payment'
    case 'cancel_order':
      return 'Cancel Order'
    case 'create_refund':
      return 'Issue Refund'
  }
}

function formatBusinessStatusLabel(value: string | null | undefined): string {
  if (!value) return 'Unknown'
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
}

function getStatusBadgeProps(
  status: DisplayStatus,
  verified?: boolean
): {
  label: string
  variant: 'default' | 'secondary' | 'destructive' | 'outline'
  className?: string
} {
  if (status === 'pending_confirmation') {
    return {
      label: 'Awaiting confirmation',
      variant: 'outline',
      className: 'border-amber-500/50 text-amber-700 dark:text-amber-400',
    }
  }
  if (status === 'completed' && verified !== false) {
    return { label: 'Completed', variant: 'secondary' }
  }
  if (status === 'canceled') {
    return { label: 'Cancelled', variant: 'outline' }
  }
  if (status === 'partial') {
    return {
      label: 'Partially completed',
      variant: 'outline',
      className: 'border-amber-500/50 text-amber-700 dark:text-amber-400',
    }
  }
  if (status === 'failed') {
    return { label: 'Failed', variant: 'destructive' }
  }
  if (status === 'expired') {
    return { label: 'Expired', variant: 'outline' }
  }
  return {
    label: 'Verification required',
    variant: 'outline',
    className: 'border-amber-500/50 text-amber-700 dark:text-amber-400',
  }
}

function getMissingPermissionBusinessMessage(actionType: ActionType): string {
  switch (actionType) {
    case 'fulfill_order':
      return 'Your account may not have permission to ship this order. Contact your store administrator.'
    case 'capture_payment':
      return 'Your account may not have permission to capture this payment. Contact your store administrator.'
    case 'cancel_order':
      return 'Your account may not have permission to cancel this order. Contact your store administrator.'
    case 'create_refund':
      return 'Your account may not have permission to issue a refund for this order. Contact your store administrator.'
  }
}

function toBusinessRuleMessage(rule: { rule: string; passed: boolean; message: string }): string {
  switch (rule.rule) {
    case 'order_not_canceled':
    case 'order_not_already_canceled':
      return rule.passed ? 'Order is active and eligible' : 'This order has already been cancelled'
    case 'pending_fulfillment_available':
      return rule.passed
        ? 'Order is awaiting fulfillment'
        : 'No unshipped fulfillment is available for this order'
    case 'payment_ready':
      return rule.passed ? 'Payment received' : 'Payment has not been received yet'
    case 'capturable_payment_available':
      return rule.passed
        ? 'Authorized payment is ready to capture'
        : 'No authorized payment is available to capture'
    case 'valid_capture_amount':
      return rule.passed
        ? 'Capture amount is within authorized balance'
        : 'Requested capture amount exceeds authorized balance'
    case 'captured_payment_available':
      return rule.passed
        ? 'Captured payment is available to refund'
        : 'No captured payment is available to refund'
    case 'valid_refund_amount':
      return rule.passed
        ? 'Refund amount is within captured balance'
        : 'Requested refund amount exceeds captured balance'
    default:
      return rule.message
  }
}

function getActionChangeDescription(data: ActionPreviewResponse): string {
  const params = data.proposed_changes.parameters
  const amountRaw = typeof params.amount === 'string' || typeof params.amount === 'number'
    ? Number(params.amount)
    : null
  const formattedAmount =
    amountRaw !== null && Number.isFinite(amountRaw)
      ? formatMoney(amountRaw, data.target.currency)
      : null

  switch (data.action_type) {
    case 'fulfill_order': {
      const tracking = typeof params.tracking === 'string' ? params.tracking : null
      return `Marks ${data.target.fulfillment_number ? `fulfillment ${data.target.fulfillment_number}` : 'the pending fulfillment'} on order ${data.target.order_number} as shipped${tracking ? ` with tracking ${tracking}` : ''}.`
    }
    case 'capture_payment':
      return `Captures ${formattedAmount ?? formatMoney(data.target.total, data.target.currency)} on ${data.target.payment_number ? `payment ${data.target.payment_number}` : 'the authorized payment'} for order ${data.target.order_number}.`
    case 'cancel_order':
      return `Cancels order ${data.target.order_number}. Any paid or authorized payments will remain untouched unless refunded separately.`
    case 'create_refund':
      return `Issues a refund of ${formattedAmount ?? formatMoney(data.target.total, data.target.currency)} against ${data.target.payment_number ? `payment ${data.target.payment_number}` : 'the captured payment'} for order ${data.target.order_number}.`
  }
}

function getExecutionOutcomeCopy(data: ActionExecutionResponse): {
  title: string
  description: string
  tone: 'success' | 'neutral' | 'warning' | 'error'
} {
  if (data.status === 'completed' && data.verification.verified) {
    switch (data.action_type) {
      case 'fulfill_order':
        return {
          title: 'Order successfully fulfilled',
          description: `Order ${data.target.order_number} has been shipped and verified in Spree.`,
          tone: 'success',
        }
      case 'capture_payment':
        return {
          title: 'Payment capture completed',
          description: `Payment for order ${data.target.order_number} has been captured and verified in Spree.`,
          tone: 'success',
        }
      case 'cancel_order':
        return {
          title: 'Order cancellation completed',
          description: `Order ${data.target.order_number} has been cancelled and verified in Spree.`,
          tone: 'success',
        }
      case 'create_refund':
        return {
          title: 'Refund successfully issued',
          description: `The refund for order ${data.target.order_number} has been recorded and verified in Spree.`,
          tone: 'success',
        }
    }
  }

  if (data.status === 'canceled') {
    return {
      title: 'Action cancelled',
      description: `No changes were made to order ${data.target.order_number}.`,
      tone: 'neutral',
    }
  }

  if (data.status === 'partial') {
    return {
      title: 'Action partially completed',
      description: `Part of the operation on order ${data.target.order_number} completed, but remaining steps require attention.`,
      tone: 'warning',
    }
  }

  if (data.status === 'failed') {
    return {
      title: 'Action could not be completed',
      description: `Order ${data.target.order_number} was not updated. Review the details and try again if needed.`,
      tone: 'error',
    }
  }

  return {
    title: 'Verification required',
    description:
      "We couldn't verify whether the change was applied. Please review the order before trying again.",
    tone: 'warning',
  }
}

function buildBusinessTransitions(data: ActionExecutionResponse): Array<{
  label: string
  before: string
  after: string
}> {
  const before = data.verification.before_state
  const after = data.verification.after_state
  if (!after) return []

  const rows: Array<{ label: string; before: string; after: string }> = []
  const pairs: Array<{ key: string; label: string }> = [
    { key: 'order_status', label: 'Order status' },
    { key: 'payment_status', label: 'Payment status' },
    { key: 'fulfillment_status', label: 'Fulfillment status' },
    { key: 'fulfillment_item_status', label: 'Shipment status' },
    { key: 'payment_item_status', label: 'Payment attempt' },
  ]

  for (const { key, label } of pairs) {
    const beforeVal = before[key]
    const afterVal = after[key]
    if (
      (typeof beforeVal === 'string' || typeof afterVal === 'string') &&
      beforeVal !== afterVal
    ) {
      rows.push({
        label,
        before: formatBusinessStatusLabel(typeof beforeVal === 'string' ? beforeVal : null),
        after: formatBusinessStatusLabel(typeof afterVal === 'string' ? afterVal : null),
      })
    }
  }

  return rows
}

export function ActionPreviewCard({
  data,
  isConfirming = false,
  isCancelling = false,
  isBusy = false,
  resolvedStatus,
  onConfirm,
  onCancel,
}: {
  data: ActionPreviewResponse
  isConfirming?: boolean
  isCancelling?: boolean
  isBusy?: boolean
  resolvedStatus?: ActionExecutionResponse['status'] | null
  onConfirm?: (actionId: string, payloadHash: string) => void
  onCancel?: (actionId: string) => void
}) {
  const [showDetails, setShowDetails] = useState(false)

  const isResolved = Boolean(resolvedStatus)
  const anyPending = Boolean(isConfirming || isCancelling || isBusy)
  const prelimPerm = data.preconditions.preliminary_permission_check
  const hasPermissionBlocker = prelimPerm.checked && !prelimPerm.allowed
  const hasRuleFailure = data.preconditions.business_rules.some((rule) => !rule.passed)
  const isBlocked = hasPermissionBlocker || hasRuleFailure

  const statusBadge = getStatusBadgeProps(resolvedStatus ?? data.status)
  const params = data.proposed_changes.parameters
  const actionAmountRaw =
    typeof params.amount === 'string' || typeof params.amount === 'number'
      ? Number(params.amount)
      : null
  const actionAmount =
    actionAmountRaw !== null && Number.isFinite(actionAmountRaw)
      ? formatMoney(actionAmountRaw, data.target.currency)
      : null

  const affectedParts = [`Order ${data.target.order_number}`]
  if (data.target.fulfillment_number) {
    affectedParts.push(`Fulfillment ${data.target.fulfillment_number}`)
  }
  if (data.target.payment_number) {
    affectedParts.push(`Payment ${data.target.payment_number}`)
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-base">{formatActionLabel(data.action_type)}</CardTitle>
            <CardDescription>{affectedParts.join(' · ')}</CardDescription>
          </div>
          <Badge variant={statusBadge.variant} className={statusBadge.className}>
            {statusBadge.label}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="grid gap-3 rounded-md border bg-muted/30 p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div className="text-xs text-muted-foreground">Order status</div>
            <div className="font-medium">{formatBusinessStatusLabel(data.target.order_status)}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Payment</div>
            <div className="font-medium">{formatBusinessStatusLabel(data.target.payment_status)}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Fulfillment</div>
            <div className="font-medium">{formatBusinessStatusLabel(data.target.fulfillment_status)}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              {actionAmount ? 'Action amount' : 'Order total'}
            </div>
            <div className="font-medium">
              {actionAmount ?? formatMoney(data.target.total, data.target.currency)}
            </div>
          </div>
        </div>

        <div className="space-y-1 text-sm">
          <div className="font-medium">What will change</div>
          <p className="text-muted-foreground">{getActionChangeDescription(data)}</p>
        </div>

        {data.proposed_changes.financial_impact_warning ? (
          <Alert>
            <AlertTriangleIcon className="h-4 w-4" />
            <AlertTitle>Financial impact notice</AlertTitle>
            <AlertDescription>{data.proposed_changes.financial_impact_warning}</AlertDescription>
          </Alert>
        ) : null}

        {hasPermissionBlocker ? (
          <Alert variant="destructive">
            <AlertTriangleIcon className="h-4 w-4" />
            <AlertTitle>Additional permission required</AlertTitle>
            <AlertDescription>{getMissingPermissionBusinessMessage(data.action_type)}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1.5 text-sm">
          <div className="font-medium">Readiness checks</div>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {data.preconditions.business_rules.map((rule) => (
              <li key={rule.rule} className="flex items-center gap-1.5">
                {rule.passed ? (
                  <CheckCircle2Icon className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0 text-destructive" />
                )}
                <span>{toBusinessRuleMessage(rule)}</span>
              </li>
            ))}
            {!hasPermissionBlocker ? (
              <li className="flex items-center gap-1.5">
                <CheckCircle2Icon className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>
                  {prelimPerm.checked
                    ? 'Your account appears permitted to perform this action'
                    : 'Permissions will be verified when executed'}
                </span>
              </li>
            ) : null}
          </ul>
        </div>

        {!isResolved && (onConfirm || onCancel) ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {onConfirm ? (
              <Button
                type="button"
                disabled={anyPending || isBlocked}
                onClick={() => onConfirm(data.action_id, data.payload_hash)}
              >
                {isConfirming ? 'Executing...' : 'Confirm & Execute'}
              </Button>
            ) : null}
            {onCancel ? (
              <Button
                type="button"
                variant="outline"
                disabled={anyPending}
                onClick={() => onCancel(data.action_id)}
              >
                {isCancelling ? 'Cancelling...' : 'Cancel'}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="border-t pt-2">
          <button
            type="button"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((prev) => !prev)}
            className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {showDetails ? 'Hide details' : 'View details'}
          </button>

          {showDetails ? (
            <div className="mt-2 space-y-2 rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
              <div>
                <span className="font-medium text-foreground">Action ID:</span>{' '}
                <span className="font-mono">{data.action_id}</span>
              </div>
              <div>
                <span className="font-medium text-foreground">Operation:</span>{' '}
                <span className="font-mono">{data.proposed_changes.operation}</span>
              </div>
              <div>
                <span className="font-medium text-foreground">Endpoint:</span>{' '}
                <span className="font-mono">{data.proposed_changes.endpoint}</span>
              </div>
              <div>
                <span className="font-medium text-foreground">Expires:</span> {data.expires_at}
              </div>
              <div>
                <span className="font-medium text-foreground">Permission diagnostics:</span>{' '}
                {prelimPerm.note}
              </div>
              <div className="space-y-1">
                <div className="font-medium text-foreground">Validation checks:</div>
                {data.preconditions.business_rules.map((rule) => (
                  <div key={rule.rule} className="font-mono">
                    [{rule.passed ? 'PASS' : 'FAIL'}] {rule.rule}: {rule.message}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}

export function ActionExecutionCard({ data }: { data: ActionExecutionResponse }) {
  const [showDetails, setShowDetails] = useState(false)

  const outcome = getExecutionOutcomeCopy(data)
  const badge = getStatusBadgeProps(data.status, data.verification.verified)
  const transitions = buildBusinessTransitions(data)

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-base">{formatActionLabel(data.action_type)}</CardTitle>
            <CardDescription>Order {data.target.order_number}</CardDescription>
          </div>
          <Badge variant={badge.variant} className={badge.className}>
            {badge.label}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <Alert variant={outcome.tone === 'error' ? 'destructive' : 'default'}>
          {outcome.tone === 'success' ? (
            <CheckCircle2Icon className="h-4 w-4" />
          ) : outcome.tone === 'neutral' ? (
            <ClockIcon className="h-4 w-4" />
          ) : (
            <AlertTriangleIcon className="h-4 w-4" />
          )}
          <AlertTitle>{outcome.title}</AlertTitle>
          <AlertDescription>{outcome.description}</AlertDescription>
        </Alert>

        {transitions.length > 0 ? (
          <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm sm:grid-cols-2">
            {transitions.map((item) => (
              <div key={item.label}>
                <div className="text-xs text-muted-foreground">{item.label}</div>
                <div className="font-medium">
                  {item.before} → {item.after}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <div className="border-t pt-2">
          <button
            type="button"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((prev) => !prev)}
            className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {showDetails ? 'Hide details' : 'View details'}
          </button>

          {showDetails ? (
            <div className="mt-2 space-y-2 rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
              <div>
                <span className="font-medium text-foreground">Action ID:</span>{' '}
                <span className="font-mono">{data.action_id}</span>
              </div>
              {data.workflow_run_id ? (
                <div>
                  <span className="font-medium text-foreground">Workflow Run ID:</span>{' '}
                  <span className="font-mono">{data.workflow_run_id}</span>
                </div>
              ) : null}
              <div>
                <span className="font-medium text-foreground">Verification:</span>{' '}
                {data.verification.summary}
                {data.verification.checked_at ? ` (${data.verification.checked_at})` : ''}
              </div>
              {data.steps.length > 0 ? (
                <div className="space-y-1">
                  <div className="font-medium text-foreground">Execution steps:</div>
                  {data.steps.map((step) => (
                    <div key={step.step_id} className="font-mono">
                      {step.operation} [{step.status}]: {step.summary}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}
