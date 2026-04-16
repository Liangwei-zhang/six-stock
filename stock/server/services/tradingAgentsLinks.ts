function asNonEmptyString(value: string | null | undefined): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized ? normalized : null;
}

function normalizeAbsoluteTradingAgentsUrl(url: URL, operatorBaseUrl: string | null | undefined): string {
  if (url.hostname !== 'host.docker.internal') {
    return url.toString();
  }

  const normalizedOperatorBaseUrl = toTradingAgentsOperatorBaseUrl(operatorBaseUrl);
  if (normalizedOperatorBaseUrl) {
    const operatorBase = new URL(normalizedOperatorBaseUrl);
    url.protocol = operatorBase.protocol;
    url.host = operatorBase.host;
    return url.toString();
  }

  url.hostname = '127.0.0.1';
  return url.toString();
}

export function toTradingAgentsOperatorBaseUrl(baseUrl: string | null | undefined): string | null {
  const normalized = asNonEmptyString(baseUrl);
  if (!normalized) return null;

  try {
    const parsed = new URL(normalized);
    if (parsed.hostname === 'host.docker.internal') {
      parsed.hostname = '127.0.0.1';
    }
    parsed.search = '';
    parsed.hash = '';
    if (parsed.pathname === '/' || !parsed.pathname) {
      return parsed.origin;
    }
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

export function resolveTradingAgentsOperatorUrl(
  url: string | null | undefined,
  operatorBaseUrl: string | null | undefined,
): string | null {
  const normalizedUrl = asNonEmptyString(url);
  if (!normalizedUrl) return null;

  try {
    return normalizeAbsoluteTradingAgentsUrl(new URL(normalizedUrl), operatorBaseUrl);
  } catch {
    const normalizedBaseUrl = toTradingAgentsOperatorBaseUrl(operatorBaseUrl);
    if (!normalizedBaseUrl) return normalizedUrl;
    try {
      const baseUrl = normalizedBaseUrl.endsWith('/') ? normalizedBaseUrl : `${normalizedBaseUrl}/`;
      return new URL(normalizedUrl, baseUrl).toString();
    } catch {
      return normalizedUrl;
    }
  }
}

export function resolveTradingAgentsOperatorPayload(
  payload: Record<string, unknown> | null,
  operatorBaseUrl: string | null | undefined,
): Record<string, unknown> | null {
  if (!payload) return null;

  return {
    ...payload,
    ...(Object.prototype.hasOwnProperty.call(payload, 'report_uri')
      ? { report_uri: resolveTradingAgentsOperatorUrl(typeof payload.report_uri === 'string' ? payload.report_uri : null, operatorBaseUrl) }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(payload, 'result_uri')
      ? { result_uri: resolveTradingAgentsOperatorUrl(typeof payload.result_uri === 'string' ? payload.result_uri : null, operatorBaseUrl) }
      : {}),
  };
}