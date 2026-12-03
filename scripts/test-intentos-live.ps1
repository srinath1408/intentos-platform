param(
  [string]$EnvFile = (Join-Path $PSScriptRoot "..\intentos-backend\.env"),
  [string]$BaseUrl = "",
  [string]$UserJwt = $env:INTENTOS_TEST_USER_JWT,
  [string]$StoreId = $env:INTENTOS_TEST_STORE_ID,
  [string]$RestrictedUserJwt = $env:INTENTOS_TEST_RESTRICTED_USER_JWT
)

$ErrorActionPreference = "Stop"

function Read-DotEnv {
  param([string]$Path)
  if (-not (Test-Path $Path)) {
    throw "Env file not found at $Path"
  }
  $map = @{}
  foreach ($line in Get-Content -Path $Path) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
    $idx = $trimmed.IndexOf("=")
    if ($idx -lt 1) { continue }
    $key = $trimmed.Substring(0, $idx).Trim()
    $val = $trimmed.Substring($idx + 1).Trim()
    if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
      $val = $val.Substring(1, $val.Length - 2)
    }
    $map[$key] = $val
  }
  return $map
}

function Invoke-HttpJson {
  param(
    [string]$Method,
    [string]$Url,
    [hashtable]$Headers = @{},
    [string]$Body = ""
  )

  $params = @{
    Method          = $Method
    Uri             = $Url
    Headers         = $Headers
    UseBasicParsing = $true
  }
  if ($Method -eq "POST") {
    $params["ContentType"] = "application/json"
    $params["Body"] = $Body
  }

  try {
    $resp = Invoke-WebRequest @params
    $json = $null
    if ($resp.Content) {
      try { $json = $resp.Content | ConvertFrom-Json } catch { $json = $null }
    }
    return [pscustomobject]@{
      StatusCode = [int]$resp.StatusCode
      Json       = $json
      RawBody    = $resp.Content
    }
  } catch {
    $status = 0
    $raw = ""
    if ($_.Exception.Response) {
      try { $status = [int]$_.Exception.Response.StatusCode } catch { $status = 0 }
      try {
        $stream = $_.Exception.Response.GetResponseStream()
        if ($stream) {
          $reader = New-Object System.IO.StreamReader($stream)
          $raw = $reader.ReadToEnd()
          $reader.Dispose()
        }
      } catch {
        $raw = ""
      }
    }
    if (-not $raw -and $_.ErrorDetails -and $_.ErrorDetails.Message) {
      $raw = $_.ErrorDetails.Message
    }
    $json = $null
    if ($raw) {
      try { $json = $raw | ConvertFrom-Json } catch { $json = $null }
    }
    return [pscustomobject]@{
      StatusCode = $status
      Json       = $json
      RawBody    = $raw
    }
  }
}

$envMap = Read-DotEnv -Path $EnvFile
if ($envMap["NODE_ENV"] -eq "production") {
  throw "Refusing to run live acceptance tests when NODE_ENV=production."
}

$port = if ($envMap["PORT"]) { $envMap["PORT"] } else { "4000" }
if (-not $BaseUrl) {
  $BaseUrl = "http://localhost:$port"
}

$serviceToken = $envMap["INTENTOS_API_TOKEN"]
if (-not $serviceToken) {
  throw "INTENTOS_API_TOKEN is missing from $EnvFile"
}

$health = Invoke-HttpJson -Method "GET" -Url "$BaseUrl/health"
if ($health.StatusCode -ne 200) {
  throw "IntentOS backend health check failed at $BaseUrl/health (HTTP $($health.StatusCode)). Ensure intentos-backend is running."
}

$useUserJwt = [bool]($UserJwt -and $StoreId)
$defaultHeaders = if ($useUserJwt) {
  @{
    "X-IntentOS-Auth-Mode" = "user_jwt"
    "Authorization"        = "Bearer $UserJwt"
    "X-Spree-Store-Id"     = $StoreId
  }
} else {
  @{
    "X-IntentOS-Auth-Mode" = "service"
    "Authorization"        = "Bearer $serviceToken"
  }
}

$queryUrl = "$BaseUrl/api/intent-os/query"
$results = New-Object System.Collections.Generic.List[object]

function Add-TestResult {
  param(
    [string]$Category,
    [string]$Name,
    [string]$Prompt,
    [string]$Status, # PASSED | FAILED | NOT TESTED
    [int]$HttpStatus,
    [string]$DetectedIntent,
    [string]$DetectedMode,
    [int]$AssertionsPassed,
    [int]$AssertionsFailed,
    [string]$ActualVsExpected,
    [string]$SanitizedError
  )
  $results.Add([pscustomobject]@{
    Category         = $Category
    Name             = $Name
    Prompt           = $Prompt
    Status           = $Status
    HttpStatus       = $HttpStatus
    DetectedIntent   = $DetectedIntent
    DetectedMode     = $DetectedMode
    AssertionsPassed = $AssertionsPassed
    AssertionsFailed = $AssertionsFailed
    ActualVsExpected = $ActualVsExpected
    SanitizedError   = $SanitizedError
  })
}

function Run-QueryTest {
  param(
    [string]$Category,
    [string]$Name,
    [string]$Prompt,
    [hashtable]$Headers = $defaultHeaders,
    [scriptblock]$AssertFn
  )

  $body = (@{ prompt = $Prompt } | ConvertTo-Json -Compress)
  $resp = Invoke-HttpJson -Method "POST" -Url $queryUrl -Headers $Headers -Body $body
  $json = $resp.Json

  $intent = if ($json -and $json.intent) { [string]$json.intent } else { "none" }
  $mode = if ($json -and $json.mode) { [string]$json.mode } elseif ($json -and $json.ranking) { [string]$json.ranking.method } else { "n/a" }
  $errMsg = if ($json -and $json.error) { "$($json.error.code): $($json.error.message)" } else { "" }

  $checks = & $AssertFn $resp
  $passed = @($checks | Where-Object { $_.Ok }).Count
  $failedList = @($checks | Where-Object { -not $_.Ok })
  $failed = $failedList.Count
  $status = if ($failed -eq 0) { "PASSED" } else { "FAILED" }
  $summaryText = ($checks | ForEach-Object {
    if ($_.Ok) { "$($_.Label)=$($_.Actual)" } else { "FAIL($($_.Label): actual=$($_.Actual) expected=$($_.Expected))" }
  }) -join "; "

  Add-TestResult -Category $Category -Name $Name -Prompt $Prompt -Status $status -HttpStatus $resp.StatusCode `
    -DetectedIntent $intent -DetectedMode $mode -AssertionsPassed $passed -AssertionsFailed $failed `
    -ActualVsExpected $summaryText -SanitizedError $errMsg
}

function Assert-Check {
  param([string]$Label, [bool]$Ok, $Actual, $Expected)
  return [pscustomobject]@{
    Label    = $Label
    Ok       = $Ok
    Actual   = "$Actual"
    Expected = "$Expected"
  }
}

Write-Host "=== IntentOS Live Backend Acceptance Runner ==="
Write-Host "Target: $BaseUrl | Auth Mode: $(if ($useUserJwt) { 'user_jwt' } else { 'service' })"
Write-Host ""

# 1. Product Intelligence
Run-QueryTest -Category "Product Intelligence" -Name "Top 3 products weighted ranking" `
  -Prompt "Compare the three best-selling products this month by revenue, units sold and price." -AssertFn {
  param($r)
  $j = $r.Json
  $validProducts = ($j -and $j.products -and $j.products.Count -eq 3 -and
    (@($j.products | Where-Object { $_.name -and ($_.units_sold -ge 0) -and ($_.net_revenue.amount -ge 0) }).Count -eq 3))
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "compare_top_products") $j.intent "compare_top_products"),
    (Assert-Check "sort_by" ($j.ranking.sort_by -eq "weighted_score") $j.ranking.sort_by "weighted_score"),
    (Assert-Check "sort_dir" ($j.ranking.sort_direction -eq "desc") $j.ranking.sort_direction "desc"),
    (Assert-Check "currency" ($j.currency -eq "INR") $j.currency "INR"),
    (Assert-Check "preset" ($j.period.preset -eq "month_to_date") $j.period.preset "month_to_date"),
    (Assert-Check "products_valid" $validProducts $j.products.Count 3)
  )
}

# 2. Payment Investigation
Run-QueryTest -Category "Payment Investigation" -Name "R1072 recovered retry" `
  -Prompt "Investigate payment attempts for order R1072." -AssertFn {
  param($r)
  $j = $r.Json
  $o = if ($j.orders -and $j.orders.Count -ge 1) { $j.orders[0] } else { $null }
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_payments") $j.intent "investigate_payments"),
    (Assert-Check "mode" ($j.mode -eq "order_lookup") $j.mode "order_lookup"),
    (Assert-Check "outcome" ($o.outcome -eq "recovered") $o.outcome "recovered"),
    (Assert-Check "attempts" ($o.attempts_count -eq 2) $o.attempts_count 2)
  )
}

Run-QueryTest -Category "Payment Investigation" -Name "R1067 canceled/voided" `
  -Prompt "Investigate payment on order R1067." -AssertFn {
  param($r)
  $j = $r.Json
  $o = if ($j.orders -and $j.orders.Count -ge 1) { $j.orders[0] } else { $null }
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_payments") $j.intent "investigate_payments"),
    (Assert-Check "outcome" ($o.outcome -eq "canceled_voided") $o.outcome "canceled_voided")
  )
}

Run-QueryTest -Category "Payment Investigation" -Name "R1066 completed payment" `
  -Prompt "Investigate payment on order R1066." -AssertFn {
  param($r)
  $j = $r.Json
  $o = if ($j.orders -and $j.orders.Count -ge 1) { $j.orders[0] } else { $null }
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_payments") $j.intent "investigate_payments"),
    (Assert-Check "outcome" ($o.outcome -eq "paid") $o.outcome "paid")
  )
}

Run-QueryTest -Category "Payment Investigation" -Name "Monthly payment summary" `
  -Prompt "Summarize payment outcomes this month." -AssertFn {
  param($r)
  $j = $r.Json
  $s = $j.summary
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_payments") $j.intent "investigate_payments"),
    (Assert-Check "mode" ($j.mode -eq "summary") $j.mode "summary"),
    (Assert-Check "evaluated" ($s.orders_evaluated -eq 34) $s.orders_evaluated 34),
    (Assert-Check "affected" ($s.unique_affected_orders -eq 7) $s.unique_affected_orders 7),
    (Assert-Check "recovered" ($s.recovered_orders_count -eq 3) $s.recovered_orders_count 3),
    (Assert-Check "unresolved" ($s.unresolved_failed_orders_count -eq 0) $s.unresolved_failed_orders_count 0),
    (Assert-Check "canceled_voided" ($s.canceled_voided_orders_count -eq 4) $s.canceled_voided_orders_count 4),
    (Assert-Check "attempts" ($s.total_payment_attempts -eq 37) $s.total_payment_attempts 37)
  )
}

# 3. Order Intelligence
Run-QueryTest -Category "Order Intelligence" -Name "Order lookup R1072" `
  -Prompt "Show me order R1072." -AssertFn {
  param($r)
  $j = $r.Json
  $o = if ($j.orders -and $j.orders.Count -ge 1) { $j.orders[0] } else { $null }
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "mode" ($j.mode -eq "order_lookup") $j.mode "order_lookup"),
    (Assert-Check "order_status" ($o.order_status -eq "placed") $o.order_status "placed"),
    (Assert-Check "payment_status" ($o.payment_status -eq "paid") $o.payment_status "paid"),
    (Assert-Check "fulfillment_status" ($o.fulfillment_status -eq "unfulfilled") $o.fulfillment_status "unfulfilled"),
    (Assert-Check "currency" ($o.currency -eq "INR") $o.currency "INR"),
    (Assert-Check "total" ($o.total -eq 5534) $o.total 5534)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Order lookup R1066" `
  -Prompt "Show me order R1066." -AssertFn {
  param($r)
  $j = $r.Json
  $o = if ($j.orders -and $j.orders.Count -ge 1) { $j.orders[0] } else { $null }
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "order_status" ($o.order_status -eq "placed") $o.order_status "placed"),
    (Assert-Check "payment_status" ($o.payment_status -eq "paid") $o.payment_status "paid"),
    (Assert-Check "fulfillment_status" ($o.fulfillment_status -eq "unfulfilled") $o.fulfillment_status "unfulfilled"),
    (Assert-Check "currency" ($o.currency -eq "INR") $o.currency "INR"),
    (Assert-Check "total" ($o.total -eq 3404) $o.total 3404)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Unfulfilled orders this month" `
  -Prompt "Find orders placed this month that are still unfulfilled." -AssertFn {
  param($r)
  $j = $r.Json
  $inr = @($j.summary.totals_by_currency | Where-Object { $_.currency -eq "INR" }) | Select-Object -First 1
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "filter" ($j.filter -eq "unfulfilled") $j.filter "unfulfilled"),
    (Assert-Check "count" ($j.summary.orders_evaluated -eq 8) $j.summary.orders_evaluated 8),
    (Assert-Check "inr_total" ($inr.total_amount -eq 55732) $inr.total_amount 55732)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Canceled orders this month" `
  -Prompt "Find canceled orders this month." -AssertFn {
  param($r)
  $j = $r.Json
  $inr = @($j.summary.totals_by_currency | Where-Object { $_.currency -eq "INR" }) | Select-Object -First 1
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "filter" ($j.filter -eq "canceled") $j.filter "canceled"),
    (Assert-Check "count" ($j.summary.orders_evaluated -eq 4) $j.summary.orders_evaluated 4),
    (Assert-Check "inr_total" ($inr.total_amount -eq 17876) $inr.total_amount 17876)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Orders awaiting shipment" `
  -Prompt "How many orders are awaiting shipment?" -AssertFn {
  param($r)
  $j = $r.Json
  $unful = $j.summary.counts_by_fulfillment_status.unfulfilled
  $ful = $j.summary.counts_by_fulfillment_status.fulfilled
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "filter" ($j.filter -eq "awaiting_shipment") $j.filter "awaiting_shipment"),
    (Assert-Check "evaluated" ($j.summary.orders_evaluated -eq 16) $j.summary.orders_evaluated 16),
    (Assert-Check "unfulfilled" ($unful -eq 8) $unful 8),
    (Assert-Check "fulfilled" ($ful -eq 8) $ful 8)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Monthly order summary" `
  -Prompt "Summarize this month's order activity." -AssertFn {
  param($r)
  $j = $r.Json
  $inr = @($j.summary.totals_by_currency | Where-Object { $_.currency -eq "INR" }) | Select-Object -First 1
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "mode" ($j.mode -eq "order_summary") $j.mode "order_summary"),
    (Assert-Check "evaluated" ($j.summary.orders_evaluated -eq 34) $j.summary.orders_evaluated 34),
    (Assert-Check "placed" ($j.summary.counts_by_status.placed -eq 30) $j.summary.counts_by_status.placed 30),
    (Assert-Check "canceled" ($j.summary.canceled_count -eq 4) $j.summary.canceled_count 4),
    (Assert-Check "inr_total" ($inr.total_amount -eq 591026) $inr.total_amount 591026)
  )
}

Run-QueryTest -Category "Order Intelligence" -Name "Multi-shipment filter (empty)" `
  -Prompt "Show orders with multiple shipments." -AssertFn {
  param($r)
  $j = $r.Json
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($j.intent -eq "investigate_orders") $j.intent "investigate_orders"),
    (Assert-Check "filter" ($j.filter -eq "multi_shipment") $j.filter "multi_shipment"),
    (Assert-Check "matches" ($j.orders.Count -eq 0) $j.orders.Count 0)
  )
}

# 4. Intent Routing
Run-QueryTest -Category "Routing" -Name "Order-first routing without payment terms" `
  -Prompt "Investigate order R1072." -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($r.Json.intent -eq "investigate_orders") $r.Json.intent "investigate_orders")
  )
}

Run-QueryTest -Category "Routing" -Name "Payment-first routing with payment terms" `
  -Prompt "Investigate payment attempts for order R1072." -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($r.Json.intent -eq "investigate_payments") $r.Json.intent "investigate_payments")
  )
}

Run-QueryTest -Category "Routing" -Name "Product ranking routing" `
  -Prompt "Compare the three best-selling products this month." -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 200) $r.StatusCode 200),
    (Assert-Check "intent" ($r.Json.intent -eq "compare_top_products") $r.Json.intent "compare_top_products")
  )
}

# 5. Unsupported Mutations
$mutations = @(
  @{ Name = "Reject cancel"; Prompt = "Cancel order R1072." },
  @{ Name = "Reject refund"; Prompt = "Refund order R1072." },
  @{ Name = "Reject ship"; Prompt = "Ship order R1072." },
  @{ Name = "Reject fulfill"; Prompt = "Fulfill order R1066." },
  @{ Name = "Reject deliver"; Prompt = "Deliver fulfillment R1066-F1." }
)
foreach ($m in $mutations) {
  Run-QueryTest -Category "Mutations" -Name $m.Name -Prompt $m.Prompt -AssertFn {
    param($r)
    @(
      (Assert-Check "http" ($r.StatusCode -eq 422) $r.StatusCode 422),
      (Assert-Check "error_code" ($r.Json.error.code -eq "unsupported_intent") $r.Json.error.code "unsupported_intent")
    )
  }
}

# 6. Authentication & Authorization Failures
Run-QueryTest -Category "Auth & RBAC" -Name "Missing auth mode header" `
  -Prompt "Show me order R1072." -Headers @{ "Authorization" = "Bearer invalid" } -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 400) $r.StatusCode 400)
  )
}

Run-QueryTest -Category "Auth & RBAC" -Name "Invalid service token" `
  -Prompt "Show me order R1072." -Headers @{
    "X-IntentOS-Auth-Mode" = "service"
    "Authorization"        = "Bearer wrong-service-token"
  } -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 401) $r.StatusCode 401)
  )
}

Run-QueryTest -Category "Auth & RBAC" -Name "Malformed JWT in user_jwt mode" `
  -Prompt "Show me order R1072." -Headers @{
    "X-IntentOS-Auth-Mode" = "user_jwt"
    "Authorization"        = "Bearer not-a-jwt"
    "X-Spree-Store-Id"     = "store_1"
  } -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 401) $r.StatusCode 401)
  )
}

Run-QueryTest -Category "Auth & RBAC" -Name "Missing X-Spree-Store-Id in user_jwt mode" `
  -Prompt "Show me order R1072." -Headers @{
    "X-IntentOS-Auth-Mode" = "user_jwt"
    "Authorization"        = "Bearer aaa.bbb.ccc"
  } -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 400) $r.StatusCode 400)
  )
}

Run-QueryTest -Category "Auth & RBAC" -Name "Invalid 3-part JWT rejected by Spree (401)" `
  -Prompt "Show me order R1072." -Headers @{
    "X-IntentOS-Auth-Mode" = "user_jwt"
    "Authorization"        = "Bearer invalid.jwt.signature"
    "X-Spree-Store-Id"     = $(if ($StoreId) { $StoreId } else { "store_1" })
  } -AssertFn {
  param($r)
  @(
    (Assert-Check "http" ($r.StatusCode -eq 401) $r.StatusCode 401)
  )
}

if ($RestrictedUserJwt -and $StoreId) {
  Run-QueryTest -Category "Auth & RBAC" -Name "Restricted user 403 enforcement" `
    -Prompt "Show me order R1072." -Headers @{
      "X-IntentOS-Auth-Mode" = "user_jwt"
      "Authorization"        = "Bearer $RestrictedUserJwt"
      "X-Spree-Store-Id"     = $StoreId
    } -AssertFn {
    param($r)
    @(
      (Assert-Check "http" ($r.StatusCode -eq 403) $r.StatusCode 403)
    )
  }
} else {
  Add-TestResult -Category "Auth & RBAC" -Name "Restricted user 403 enforcement" `
    -Prompt "Show me order R1072." -Status "NOT TESTED" -HttpStatus 0 -DetectedIntent "n/a" -DetectedMode "n/a" `
    -AssertionsPassed 0 -AssertionsFailed 0 `
    -ActualVsExpected "No restricted staff JWT/account configured in spree_development" -SanitizedError ""
}

# Report Table
foreach ($item in $results) {
  Write-Host "[$($item.Status)] [$($item.Category)] $($item.Name)"
  Write-Host "  Prompt: $($item.Prompt)"
  Write-Host "  HTTP: $($item.HttpStatus) | Intent: $($item.DetectedIntent) | Mode: $($item.DetectedMode)"
  Write-Host "  Assertions: $($item.AssertionsPassed) passed, $($item.AssertionsFailed) failed"
  Write-Host "  Checks: $($item.ActualVsExpected)"
  if ($item.SanitizedError) {
    Write-Host "  Error: $($item.SanitizedError)"
  }
  Write-Host ""
}

$totalPassed = @($results | Where-Object { $_.Status -eq "PASSED" }).Count
$totalFailed = @($results | Where-Object { $_.Status -eq "FAILED" }).Count
$totalNotTested = @($results | Where-Object { $_.Status -eq "NOT TESTED" }).Count

Write-Host "=== Summary ==="
Write-Host "Total: $($results.Count) | Passed: $totalPassed | Failed: $totalFailed | Not Tested: $totalNotTested"
Write-Host ""
Write-Host "By Capability:"
$results | Group-Object Category | ForEach-Object {
  $p = @($_.Group | Where-Object { $_.Status -eq "PASSED" }).Count
  $f = @($_.Group | Where-Object { $_.Status -eq "FAILED" }).Count
  $n = @($_.Group | Where-Object { $_.Status -eq "NOT TESTED" }).Count
  Write-Host "  - $($_.Name): $p passed, $f failed, $n not tested"
}

if ($totalFailed -gt 0) {
  Write-Host ""
  Write-Host "=== Failed Test Details ==="
  $results | Where-Object { $_.Status -eq "FAILED" } | ForEach-Object {
    Write-Host "  * $($_.Name): $($_.ActualVsExpected)"
  }
  exit 1
}

exit 0
