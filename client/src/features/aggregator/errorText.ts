/** What the page says when the site or the host refuses something. Never what they said: it may hold an address or a key */

/** Only local translations reach the UI; upstream messages may contain internal data. */
export function getAggregatorErrorKey(error: unknown): string {
  const keys: Record<string, string> = {
    PUBLICATION_ACCEPTED: 'aggregator.publicationAccepted',
    PUBLICATION_STORE: 'aggregator.publicationUnavailable',
    INVALID_REQUEST: 'aggregator.errors.invalidRequest',
    MUTATION_REJECTED: 'aggregator.errors.rejected',
    RATE_LIMITED: 'aggregator.errors.rateLimited',
    UPSTREAM_UNAVAILABLE: 'aggregator.errors.unavailable',
    WINDOW_RESET: 'aggregator.resetNotice',
  };
  let value: unknown = error instanceof Error ? error.message : error;
  let status = 0;
  // Accept structured IPC errors and legacy JSON/HTTP envelopes without echoing them.
  for (let depth = 0; depth < 4; depth++) {
    if (typeof value === 'string' && value.length <= 8192) {
      const http = value.match(/^API (?:GET|POST) \/aggregator\/[\w/]+ failed \((\d{3})\):\s*([\s\S]*)$/);
      if (http) status = Number(http[1]);
      try { value = JSON.parse(http ? http[2] : value); } catch { break; }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      if (typeof record.code === 'string' && Object.prototype.hasOwnProperty.call(keys, record.code)) return keys[record.code];
      value = record.error;
    } else break;
  }
  if (status === 429) return keys.RATE_LIMITED;
  if (status >= 500) return keys.UPSTREAM_UNAVAILABLE;
  if (status >= 400) return keys.MUTATION_REJECTED;
  return 'aggregator.operationFailed';
}

// Match only known transport categories and HTTP status codes. Raw failures can contain URLs and tokens.
export function feedFailureDetail(error: string, translate: (key: string) => string): string {
  const reasons: [RegExp, string][] = [
    [/NETWORK_TIMEOUT|TimeoutError|timed? ?out|ERR_TIMED_OUT/i, 'timeout'],
    [/NETWORK_DNS|ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i, 'dns'],
    [/NETWORK_REFUSED|ECONNREFUSED|ERR_CONNECTION_REFUSED/i, 'refused'],
    [/NETWORK_TLS|ERR_CERT_|ERR_SSL_/i, 'tls'],
    [/NETWORK_INTERRUPTED|ECONNRESET|ERR_CONNECTION_RESET/i, 'interrupted'],
    [/NETWORK_CONNECT|Failed to fetch|NetworkError|ERR_INTERNET_DISCONNECTED/i, 'connect'],
  ];
  const reason = reasons.find(([pattern]) => pattern.test(error));
  if (reason) return translate('aggregator.errors.' + reason[1]);
  const status = error.match(/Aggregator upstream unavailable \(([45]\d\d)\)/i)
    ?? error.match(/(?:HTTP\s+|failed \()([45]\d\d)\b/i);
  if (status) return 'HTTP ' + status[1];
  return translate(getAggregatorErrorKey(error));
}
