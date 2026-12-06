import { SpreeError } from '@spree/admin-sdk'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  classifyIntentOsQueryError,
  type ConversationMessageRecord,
} from '../../hooks/use-intent-os-query'
import { IntentOsView, replaceRetriedFailedPair } from '../../pages/intent-os'
import { FailedQueryCard } from './failed-query-card'

describe('Failed Query Conversation Experience', () => {
  it('classifies 422 business-rule failure with confirmed no-changes and Edit and Retry', () => {
    const classified = classifyIntentOsQueryError(
      new SpreeError(
        {
          error: {
            code: 'action_precondition_failed',
            message: 'No capturable payment was found on this order.',
          },
        },
        422
      ),
      'Capture payment for order R1072'
    )

    expect(classified.kind).toBe('append_failed_turn')
    if (classified.kind !== 'append_failed_turn') throw new Error('Expected append_failed_turn')

    expect(classified.response.category).toBe('business_rule')
    expect(classified.response.change_status).toBe('no_changes_confirmed')
    expect(classified.response.allow_edit_and_retry).toBe(true)
    expect(classified.response.message).toContain('already been paid')

    const html = renderToStaticMarkup(
      <FailedQueryCard data={classified.response} onEditAndRetry={vi.fn()} />
    )
    expect(html).toContain('No business data was changed.')
    expect(html).toContain('Edit and Retry')
  })

  it('classifies 401/403 authorization failure cleanly', () => {
    const classified = classifyIntentOsQueryError(
      new SpreeError(
        {
          error: {
            code: 'spree_api_error',
            message: 'Insufficient Spree permissions',
          },
        },
        403
      ),
      'Cancel order R1072'
    )

    expect(classified.kind).toBe('append_failed_turn')
    if (classified.kind !== 'append_failed_turn') throw new Error('Expected append_failed_turn')

    expect(classified.response.category).toBe('authorization')
    expect(classified.response.change_status).toBe('no_changes_confirmed')
    expect(classified.response.allow_edit_and_retry).toBe(true)

    const html = renderToStaticMarkup(
      <FailedQueryCard data={classified.response} onEditAndRetry={vi.fn()} />
    )
    expect(html).toContain('Access restricted')
    expect(html).toContain("You don&#x27;t have permission to view this information.")
    expect(html).toContain('No business data was changed.')
    expect(html).toContain('Edit and Retry')
  })

  it('preserves draft and provides Retry on network failure before submission', () => {
    const classified = classifyIntentOsQueryError(
      new TypeError('Failed to fetch'),
      'Capture payment for order R1072'
    )

    expect(classified.kind).toBe('preserve_draft')

    const html = renderToStaticMarkup(
      <IntentOsView
        prompt="Capture payment for order R1072"
        isPending={false}
        errorMessage={classified.message}
        data={null}
        canRetryDraft={true}
        onRetryDraft={vi.fn()}
        messages={[
          {
            message_id: 'm1',
            sequence: 1,
            role: 'user',
            prompt: 'Fulfill order R1072',
            created_at: '2026-12-06T22:00:00Z',
          },
        ]}
      />
    )

    expect(html).toContain('Capture payment for order R1072')
    expect(html).toContain('draft has been preserved')
    expect(html).toContain('Retry')
  })

  it('handles 504 timeout/uncertain outcome without implying no changes or offering blind retry', () => {
    const classified = classifyIntentOsQueryError(
      new SpreeError(
        {
          error: {
            code: 'spree_api_error',
            message: 'Spree Admin API request timed out',
          },
        },
        504
      ),
      'Fulfill order R1072'
    )

    expect(classified.kind).toBe('append_failed_turn')
    if (classified.kind !== 'append_failed_turn') throw new Error('Expected append_failed_turn')

    expect(classified.response.category).toBe('timeout_uncertain')
    expect(classified.response.change_status).toBe('unverified')
    expect(classified.response.allow_edit_and_retry).toBe(false)

    const html = renderToStaticMarkup(
      <FailedQueryCard data={classified.response} onEditAndRetry={vi.fn()} />
    )
    expect(html).toContain('Verification required')
    expect(html).toContain('Outcome could not be verified')
    expect(html).not.toContain('No business data was changed.')
    expect(html).not.toContain('Edit and Retry')
  })

  it('renders failed prompt + FailedQueryCard in conversation with cleared composer and avoids duplicates on retry', () => {
    const classified = classifyIntentOsQueryError(
      new SpreeError(
        {
          error: {
            code: 'action_precondition_failed',
            message: 'No capturable payment was found on this order.',
          },
        },
        422
      ),
      'Capture payment for order R1072'
    )
    if (classified.kind !== 'append_failed_turn') throw new Error('Expected append_failed_turn')

    const messages: ConversationMessageRecord[] = [
      {
        message_id: 'm1',
        sequence: 1,
        role: 'user',
        prompt: 'Capture payment for order R1072',
        created_at: '2026-12-06T22:00:00Z',
      },
      {
        message_id: 'm2',
        sequence: 2,
        role: 'assistant',
        response: classified.response,
        created_at: '2026-12-06T22:00:01Z',
      },
    ]

    const html = renderToStaticMarkup(
      <IntentOsView
        prompt=""
        isPending={false}
        errorMessage={null}
        data={null}
        messages={messages}
        onEditAndRetry={vi.fn()}
      />
    )

    const promptIdx = html.indexOf('Capture payment for order R1072')
    const cardIdx = html.indexOf('Request could not be completed')
    expect(promptIdx).toBeGreaterThan(-1)
    expect(cardIdx).toBeGreaterThan(promptIdx)
    expect(html).toContain('Edit and Retry')

    // Retrying replaces the failed (user, failed_query) pair instead of duplicating it
    const afterRetryRemoval = replaceRetriedFailedPair(messages, 'm2')
    expect(afterRetryRemoval).toHaveLength(0)
  })

  it('extracts and renders up to 3 failed-query suggestions, omits empty section, and respects disabled state', () => {
    const classifiedWithSuggestions = classifyIntentOsQueryError(
      new SpreeError(
        {
          error: {
            code: 'unsupported_intent',
            message: 'Unsupported or ambiguous time range.',
            details: {
              suggestions: [
                {
                  label: 'Compare top 3 products this month',
                  prompt: 'Compare the three best-selling products this month by revenue, units sold and price',
                },
                {
                  label: 'Top products by units sold',
                  prompt: 'Which products sold the most units this month?',
                },
                {
                  label: 'Slow-moving products this month',
                  prompt: 'Which products are underperforming this month?',
                },
                {
                  label: 'Fourth suggestion should be truncated',
                  prompt: 'Should not appear',
                },
              ],
            } as never,
          },
        },
        422
      ),
      'Compare top products last week'
    )

    expect(classifiedWithSuggestions.kind).toBe('append_failed_turn')
    if (classifiedWithSuggestions.kind !== 'append_failed_turn') {
      throw new Error('Expected append_failed_turn')
    }
    expect(classifiedWithSuggestions.response.suggestions).toHaveLength(3)

    const withSuggestionsHtml = renderToStaticMarkup(
      <FailedQueryCard
        data={classifiedWithSuggestions.response}
        onEditAndRetry={vi.fn()}
        onSelectSuggestion={vi.fn()}
        isDisabled={true}
      />
    )
    expect(withSuggestionsHtml).toContain('Try instead:')
    expect(withSuggestionsHtml).toContain('Compare top 3 products this month')
    expect(withSuggestionsHtml).toContain('Top products by units sold')
    expect(withSuggestionsHtml).toContain('Slow-moving products this month')
    expect(withSuggestionsHtml).not.toContain('Fourth suggestion should be truncated')
    expect(withSuggestionsHtml).toContain('disabled=""')

    const withoutSuggestionsHtml = renderToStaticMarkup(
      <FailedQueryCard
        data={{
          ...classifiedWithSuggestions.response,
          suggestions: [],
        }}
        onEditAndRetry={vi.fn()}
        onSelectSuggestion={vi.fn()}
      />
    )
    expect(withoutSuggestionsHtml).not.toContain('Try instead:')
  })

  it('maps all error categories to short, client-friendly business language', () => {
    const unsupported = classifyIntentOsQueryError(
      new SpreeError(
        { error: { code: 'unsupported_intent', message: 'Unsupported request.' } },
        422
      ),
      'Show customer emails'
    )
    expect(unsupported.kind).toBe('append_failed_turn')
    if (unsupported.kind === 'append_failed_turn') {
      expect(unsupported.response.message).toBe(
        "I can't help with that request yet. Try asking about products, orders, payments, or fulfillment."
      )
    }

    const invalidAction = classifyIntentOsQueryError(
      new SpreeError(
        { error: { code: 'action_precondition_failed', message: 'Technical precondition detail' } },
        422
      ),
      'Capture payment for order R1072'
    )
    expect(invalidAction.kind).toBe('append_failed_turn')
    if (invalidAction.kind === 'append_failed_turn') {
      expect(invalidAction.response.message).toBe("This action isn't available for this order.")
    }

    const uncertain = classifyIntentOsQueryError(
      new SpreeError({ error: { code: 'spree_api_error', message: 'Timeout' } }, 504),
      'Fulfill order R1072'
    )
    expect(uncertain.kind).toBe('append_failed_turn')
    if (uncertain.kind === 'append_failed_turn') {
      expect(uncertain.response.message).toBe(
        "I couldn't verify whether this action completed. Please check the order before trying again."
      )
      expect(uncertain.response.change_status).toBe('unverified')
    }
  })
})
