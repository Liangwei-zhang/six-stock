import { describe, expect, it } from 'vitest';

import {
  resolveTradingAgentsOperatorPayload,
  resolveTradingAgentsOperatorUrl,
  toTradingAgentsOperatorBaseUrl,
} from '../services/tradingAgentsLinks.js';

describe('TradingAgents operator links', () => {
  it('maps host docker aliases to a browser-friendly local base URL', () => {
    expect(toTradingAgentsOperatorBaseUrl('http://host.docker.internal:8020')).toBe('http://127.0.0.1:8020');
  });

  it('resolves relative runtime report links against the operator base URL', () => {
    expect(
      resolveTradingAgentsOperatorUrl('/reports/runtime/orcl-stock-report.md', 'http://127.0.0.1:8020'),
    ).toBe('http://127.0.0.1:8020/reports/runtime/orcl-stock-report.md');
    expect(
      resolveTradingAgentsOperatorUrl('jobs/by-request/manual-orcl/report', 'http://127.0.0.1:8020'),
    ).toBe('http://127.0.0.1:8020/jobs/by-request/manual-orcl/report');
  });

  it('preserves absolute URLs and aligns payload link fields', () => {
    expect(
      resolveTradingAgentsOperatorUrl('http://tradingagents.local/jobs/by-request/orcl/result', 'http://127.0.0.1:8020'),
    ).toBe('http://tradingagents.local/jobs/by-request/orcl/result');
    expect(
      resolveTradingAgentsOperatorUrl('http://host.docker.internal:8020/reports/runtime/orcl-stock-report.md', 'http://127.0.0.1:8020'),
    ).toBe('http://127.0.0.1:8020/reports/runtime/orcl-stock-report.md');
    expect(
      resolveTradingAgentsOperatorPayload(
        {
          report_uri: '/reports/runtime/orcl-stock-report.md',
          result_uri: '/jobs/by-request/orcl/result',
          final_decision: 'BUY',
        },
        'http://127.0.0.1:8020',
      ),
    ).toEqual({
      report_uri: 'http://127.0.0.1:8020/reports/runtime/orcl-stock-report.md',
      result_uri: 'http://127.0.0.1:8020/jobs/by-request/orcl/result',
      final_decision: 'BUY',
    });
  });
});