# External Notification Delivery IPC v2

The delivery API returns one result per channel. Use `status` to determine acceptance and `phase`, `currentSegment` and `safeErrorCode` to diagnose a problem. See [Notification Architecture](notification-architecture.md) for event triggers, recipient selection and task ownership.

## Desktop commands and web routes

| Desktop command | Arguments and result | Scope |
| --- | --- | --- |
| `send_external_notifications_v2` | Pass `configs`, `title` and `content`. Returns `ChannelDeliveryResult[]` in input order | Sends directly to the supplied targets. The call itself does not create an automatic plan or history entry |
| `test_external_notification_v2` | Pass `config` and an optional `locale`. Returns one `ChannelDeliveryResult` | The host generates a fixed sample, defaulting to Simplified Chinese. The host test entry point records it in `tests` |
| `notification_delivery_history` | No arguments. Returns `NotificationHistorySnapshot` | Only the main desktop window can call this command. Results are scoped to the current data directory |
| `desktop_notification` | Required `test`, optional `enabled` and `locale`. Returns `[enabled, capability, receipt]` | Main desktop window only. Omit the switch when querying. A request with `test=true` cannot also change the switch. Only a test returns a receipt, otherwise it is `null` |

The command handlers and window checks are in `client/src-tauri/src/commands/core_bridge.rs`. Calls involving `clawbotLive` require the main desktop window and a build without `VITE_CLAWBOT_LAB=1`. A failed window check rejects the command before any per-channel result is returned.

Authorized web clients can read sanitized history with `GET /api/notifications/history` and test a complete configuration using `POST /api/notifications/test`. The test endpoint never fills in saved secrets. It returns HTTP 403 for `clawbotLive` and `systemNotification`. See `maapetit-web/src/notifications.rs`.

The legacy batch command `send_external_notifications` returns only `id`, `type`, `success` and `error`. The legacy test command `test_external_notification` accepts custom titles and bodies, returns success or an error and rejects `clawbotLive`. Use the fixed v2 sample for WeChat tests.

## Channel configuration and acceptance

`NotificationConfig` identifies the target with string fields `id` and `type`. The remaining fields depend on the type. The transport rejects requests that still contain sealed credentials before sending.

Desktop capability is `unsupported`, `unregistered`, `pending`, `denied`, `unavailable` or `ready`. An enable request can return `[false, "denied", null]` without a preference write. Show the permission notice in this case. Disabling revokes the in-process grant before persistence. Keep a retry action if saving fails.

| `type` | Input | Acceptance rule |
| --- | --- | --- |
| `customWebhook` | `url` and optional `headers` and `body` template | HTTP 2xx for the POST confirms acceptance by the endpoint. Downstream processing is unknown |
| `qqBot` | `appId`, `appSecret` and `userOpenid`. Use `qqMarkdown` when `format` is `markdown` | Check HTTP status and JSON evidence for each segment. Send the next segment only after acceptance |
| `serverChanMax` | `sendKey` in the case-sensitive `scx-<uid of 1 to 20 digits>-<24 letters or digits>` format | POST a nonempty JSON title and a `desp` body of at most 32 KB to the dedicated `https://<uid>.max.ft07.com/v1/send` endpoint with Bearer authentication. Accept only HTTP 200 JSON object responses containing nonempty string fields `pushid` and `message_id` with no duplicate keys |
| `clawbotLive` | Automatic delivery uses the binding and consent generation captured by the host. Tests use the current binding ID. Tokens remain in the local credential store | A candidate response still requires user confirmation. Timeouts, interrupted responses and parsing errors leave the result unknown |
| `systemNotification` | A host-issued desktop permit with ID `desktop`. JSON input cannot grant this permit | Acceptance means Windows accepted the display request. Keep an unconfirmed outcome unknown and check banner visibility separately |

QQ requires HTTP 2xx and a valid UTF-8 JSON object. `id` must be a nonempty string. `timestamp` must be a nonempty string or a signed 64-bit integer. `code`, `retcode`, `errcode` and `errno` are optional. Each supplied code must be the integer `0` or the string `"0"`. Duplicate receipt fields prevent confirmation.

An explicit QQ rejection requires no valid message ID and consistent error codes that identify a recognized rejection. Invalidated tokens are removed from the cache for the next send. WeChat distinguishes candidate responses, revocation and binding changes. A revocation can suspend only a binding that matches the request.

ServerChan Max validates the SendKey, extracts the UID, and requires a nonempty title and a body no larger than 32 KB before sending; malformed values fail as `invalid_config` without echoing the key. HTTP 400, 401 and 403 are explicit rejections and are not retried. HTTP 429 reads integer `Retry-After` seconds and advises waiting (or trying later when the value is 0 or absent) without automatic retry; 401/429 are classified from the status and headers before reading the body, and 400/403 remain explicit rejections even if reading the body fails or the batch deadline expires while reading it. HTTP 5xx responses are never retried and do not read the response body; they immediately remain `unknown` (`server_chan_max_unavailable`) because a gateway error cannot prove upstream did not accept the request. Network failures or timeouts after entering the Send phase, as well as response-body read failures or timeouts for 2xx responses, are never retried automatically and remain `unknown` so `/v1/send` without an idempotency key cannot trigger duplicate pushes. HTTP 200 without a valid receipt and other 2xx responses are unconfirmed (`server_chan_max_unconfirmed`); duplicate receipt fields and non-object JSON count as a missing receipt, and anything that cannot be confirmed stays `unknown`. `DeliveryProgress::snapshot()` includes the sanitized detail for `server_chan_max_unavailable` and `server_chan_max_unconfirmed` in the `unknown` summary. Logs record only status codes, allowlisted error codes and wait seconds; they never include the SendKey, request URL or response body. `notification_network_error` diagnostics contain only redacted fields such as operation, stage, timeout/connect/request flags, I/O kind, OS error code, HTTP status code and suppression count; they never include the SendKey, URL or response body.

## Channel result

| Field | Type and meaning |
| --- | --- |
| `id`, `type` | Strings from the dispatch target. History uses a separate anonymized ID |
| `success`, `error` | Boolean and nullable string. Only `accepted` sets `success` to `true` and `error` to `null`. Other results include a displayable summary |
| `status` | `accepted`, `failed`, `partial`, `unknown` or `not_attempted` |
| `phase` | Starts at `validation`. Other values are `token`, `connect`, `send`, `response` and `finished`. `connect` means the client is ready to start the request |
| `acceptedSegments`, `totalSegments` | The accepted count starts at `0`. The total is `null` until the segment count is known |
| `currentSegment` | Object with a one-based `index`, initially `null`. The initial `state` is `not_started`. Other values are `in_flight`, `accepted`, `rejected` and `unknown` |
| `safeErrorCode` | Nullable string. Classify errors by code rather than parsing localized text |

`DeliveryProgress::snapshot` evaluates the following cases in order.

1. If a segment is still in flight, mark both the segment and the channel `unknown`.
2. If all segments were accepted, return `accepted`.
3. If some segments were accepted and the remaining segments were not all accepted, return `partial` when nothing is in flight.
4. If none were accepted and a specific failure other than the deadline was recorded, return `failed`. This includes validation errors and explicit rejections.
5. Otherwise return `not_attempted`. For example, the token deadline can expire before a message request starts.

If QQ accepted the first segment but the second response was lost, the result includes the following fields. An explicit rejection of the second segment would produce `partial` instead.

```json
{
  "status": "unknown",
  "success": false,
  "acceptedSegments": 1,
  "totalSegments": 2,
  "currentSegment": { "index": 2, "state": "unknown" }
}
```

### Safe error codes

| Category | `safeErrorCode` |
| --- | --- |
| Configuration and initialization | `invalid_config`, `invalid_url`, `client_init`, `token_failed` |
| Network and lifecycle | `deadline`, `request_failed`, `response_read_failed`, `interrupted` |
| Webhook and QQ | `webhook_http_error`, `qq_rejected`, `qq_response_unconfirmed` |
| ServerChan Max | `server_chan_max_rejected` for explicit rejection, `server_chan_max_rate_limited` for HTTP 429 throttling, `server_chan_max_unavailable` for HTTP 5xx (no retry, still unknown), and `server_chan_max_unconfirmed` when the response lacks a usable receipt |
| WeChat confirmation | `weixin_candidate` indicates possible acceptance. `weixin_unconfirmed` indicates an inconclusive response. Both return `unknown` |
| WeChat authorization or rejection | `weixin_changed` indicates a binding or consent change, `weixin_revoked` indicates revoked authorization and `weixin_rejected` indicates explicit rejection |

### Deadlines

The batch has 60 seconds. The QQ channel has at most 45 seconds from its start, capped by the batch deadline. Token acquisition and each message request have up to 15 seconds each. The message request budget includes reading the response body. At the batch deadline the sender cancels and awaits the remaining tasks before collecting receipts.

> [!WARNING]
> Local cancellation cannot recall a dispatched request. Both `unknown` and `partial` can mean that some content reached the recipient. Avoid replaying the entire batch. `accepted` confirms only that the endpoint accepted the request. It cannot prove that a device displayed the message or the user read it.

## Desktop subscription commands

The main window calls `subscription_notification_available` to check for eligible recipients without reserving a plan. Submission has three steps.

1. `begin_subscription_notification({ kind })` accepts `shopping`, `vegetablePrice` and `starOrder`. Each kind can have one pending plan. Success returns `token`, `requestId` and `recipients`. No eligible targets or an occupied slot yields `null`.
2. `submit_subscription_notification({ token, title, body })` can claim a plan once within 240 seconds. An invalid, expired or spent token returns an empty array. After the claim, the slot stays reserved for up to 120 seconds for delivery and local persistence. Match results by target ID and type, not by the original recipient index.
3. Call `cancel_subscription_notification({ token })` during cleanup to release the slot. Cancellation before submission prevents delivery. Cleanup cannot recall a dispatched request.

## Delivery history and diagnostics

`NotificationHistorySnapshot` contains `automatic` and `tests`. Each list holds up to 100 requests in the host process. Queries filter by data directory. History stores up to 64 channels per request and puts the remaining count in `omittedChannels`. This limit only affects history. Restarting the host clears it.

- `requestId` links the start and completion of the request. `runId` can be `null`. See [Notification Architecture](notification-architecture.md) for `source` values. `startedAt` and `finishedAt` use Unix milliseconds. While a request is pending, `finishedAt` is `null`.
- Each entry in `channels` includes a process-local hash as `id`, a `type` and any available delivery evidence. Unrecognized types become `other`. History excludes titles, bodies, raw responses, `success` and `error`. Pending entries can omit `status`.
- At normal completion, a candidate without a result receives `not_attempted`. If tracking is interrupted, missing evidence becomes `unknown` with `interrupted`. A late result cannot recreate an evicted entry.

| Observation | Checks |
| --- | --- |
| A run record exists without an automatic notification | Check the event conditions, target eligibility, shutdown path, host, data directory and eviction |
| A target has no status | Inspect `finishedAt`. For completed requests, check revalidation and deadlines |
| Fewer results than expected | `useNotificationHistory.ts` refreshes every 15 seconds while the page is visible. Only a missing command or HTTP 404 falls back to `LatestDelivery`, which excludes host reports. Check authorization on HTTP 401 or 403 |
| Accepted but not visible | Check the channel, segment counts and recipient. A WeChat candidate still needs confirmation |

See `maapetit-notification/src/lib.rs`, `executor.rs`, `submission.rs`, `serverchan_max.rs` and `maapetit-app/src/delivery_history.rs` for implementation details and `client/src/notifications/delivery.ts` for client types.

## Delivery evidence and diagnostics

The host correlates notification_delivery records with history by requestId. The channel index is local to one request. Only the request UUID, index, channel enum and six evidence fields enter these records. Transport debug records also include timing. Legacy IPC retains success and error. New clients derive acceptance from status and omit free-form error text.

Weixin counts Unicode scalar values in the title, newline and body. Over 1,800 returns failed during validation with weixin_too_long before submission. A weixin_candidate stays unknown until checked on the phone. After the first segment is accepted, rejection of the second gives partial and a lost response gives unknown. Both keep the accepted count. Avoid replaying the whole message.
