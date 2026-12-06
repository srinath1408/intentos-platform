import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@spree/dashboard-ui'
import { AlertTriangleIcon } from '@spree/dashboard-ui/icons'
import type { FailedQueryResponse } from '../../hooks/use-intent-os-query'

export function FailedQueryCard({
  data,
  onEditAndRetry,
  onSelectSuggestion,
  isDisabled = false,
}: {
  data: FailedQueryResponse
  onEditAndRetry?: (originalPrompt: string) => void
  onSelectSuggestion?: (suggestedPrompt: string) => void
  isDisabled?: boolean
}) {
  const isUncertain = data.category === 'timeout_uncertain'
  const isAuth = data.category === 'authorization'
  const suggestions = (data.suggestions ?? []).slice(0, 3)

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="text-base">{data.title}</CardTitle>
          <Badge
            variant={isUncertain ? 'outline' : 'destructive'}
            className={
              isUncertain
                ? 'border-amber-500/50 text-amber-700 dark:text-amber-400'
                : undefined
            }
          >
            {isUncertain ? 'Verification required' : isAuth ? 'Access restricted' : 'Not completed'}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <Alert variant={isUncertain ? 'default' : 'destructive'}>
          <AlertTriangleIcon className="h-4 w-4" />
          <AlertTitle>{data.title}</AlertTitle>
          <AlertDescription>{data.message}</AlertDescription>
        </Alert>

        <p className="text-xs text-muted-foreground">
          {data.change_status === 'no_changes_confirmed'
            ? 'No business data was changed.'
            : 'Outcome could not be verified. Please review the order before trying again.'}
        </p>

        {suggestions.length > 0 ? (
          <div className="space-y-1.5 border-t pt-2.5">
            <p className="text-xs font-medium text-muted-foreground">Try instead:</p>
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((suggestion) => (
                <Button
                  key={suggestion.prompt}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isDisabled}
                  title={suggestion.prompt}
                  onClick={() => onSelectSuggestion?.(suggestion.prompt)}
                  className="h-auto py-1 text-xs font-normal"
                >
                  {suggestion.label}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {data.allow_edit_and_retry && onEditAndRetry ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isDisabled}
              onClick={() => onEditAndRetry(data.original_prompt)}
            >
              Edit and Retry
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
