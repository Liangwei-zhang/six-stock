import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

type ScenarioKey =
  | 'notifications-home'
  | 'admin-task-center'
  | 'admin-task-outbox'
  | 'admin-task-receipts'
  | 'admin-distribution';

interface ScenarioDefinition {
  key: ScenarioKey;
  label: string;
  path: string;
  tokenEnv: 'READPATH_USER_TOKEN' | 'READPATH_ADMIN_TOKEN';
}

interface RequestResult {
  ok: boolean;
  status: number;
  durationMs: number;
  bytes: number;
  error: string | null;
}

interface ScenarioReport {
  key: ScenarioKey;
  label: string;
  path: string;
  iterations: number;
  concurrency: number;
  warmup: number;
  totalDurationMs: number;
  requestsPerSecond: number;
  successCount: number;
  failureCount: number;
  bytesTotal: number;
  latencyMs: {
    min: number;
    avg: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  statuses: Record<string, number>;
  sampleErrors: string[];
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';
const DEFAULT_ITERATIONS = 60;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_WARMUP = 6;
const DEFAULT_OUTPUT_DIR = path.join(process.cwd(), 'logs', 'benchmarks');

const SCENARIOS: ScenarioDefinition[] = [
  {
    key: 'notifications-home',
    label: 'Notifications 首頁',
    path: '/api/notifications?page=1&limit=20',
    tokenEnv: 'READPATH_USER_TOKEN',
  },
  {
    key: 'admin-task-center',
    label: 'Task Center 總覽',
    path: '/admin-api/tasks',
    tokenEnv: 'READPATH_ADMIN_TOKEN',
  },
  {
    key: 'admin-task-outbox',
    label: 'Task Center Outbox',
    path: '/admin-api/tasks/outbox?status=failed&limit=60',
    tokenEnv: 'READPATH_ADMIN_TOKEN',
  },
  {
    key: 'admin-task-receipts',
    label: 'Task Center Receipts',
    path: '/admin-api/tasks/receipts?status=pending&followUpStatus=all&limit=60',
    tokenEnv: 'READPATH_ADMIN_TOKEN',
  },
  {
    key: 'admin-distribution',
    label: 'Distribution Console',
    path: '/admin-api/distribution?provider=all&state=all&limit=60',
    tokenEnv: 'READPATH_ADMIN_TOKEN',
  },
];

function parseArgs(argv: string[]) {
  const args = new Map<string, string>();

  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const [key, value] = raw.slice(2).split('=', 2);
    args.set(key, value ?? 'true');
  }

  return {
    baseUrl: args.get('base-url')?.trim() || process.env.READPATH_BASE_URL?.trim() || DEFAULT_BASE_URL,
    iterations: parsePositiveInteger(args.get('iterations'), process.env.READPATH_ITERATIONS, DEFAULT_ITERATIONS),
    concurrency: parsePositiveInteger(args.get('concurrency'), process.env.READPATH_CONCURRENCY, DEFAULT_CONCURRENCY),
    warmup: parseNonNegativeInteger(args.get('warmup'), process.env.READPATH_WARMUP, DEFAULT_WARMUP),
    outputDir: args.get('output-dir')?.trim() || process.env.READPATH_OUTPUT_DIR?.trim() || DEFAULT_OUTPUT_DIR,
    scenarioKeys: parseScenarioKeys(args.get('scenarios')?.trim() || process.env.READPATH_SCENARIOS?.trim() || 'all'),
  };
}

function parsePositiveInteger(cliValue: string | undefined, envValue: string | undefined, fallback: number): number {
  const raw = cliValue ?? envValue;
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

function parseNonNegativeInteger(cliValue: string | undefined, envValue: string | undefined, fallback: number): number {
  const raw = cliValue ?? envValue;
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return parsed;
}

function parseScenarioKeys(value: string): ScenarioKey[] {
  if (!value || value === 'all') return SCENARIOS.map((scenario) => scenario.key);
  const requested = value.split(',').map((item) => item.trim()).filter(Boolean);
  const validKeys = new Set<ScenarioKey>(SCENARIOS.map((scenario) => scenario.key));
  const keys = requested.filter((item): item is ScenarioKey => validKeys.has(item as ScenarioKey));
  return keys.length > 0 ? keys : SCENARIOS.map((scenario) => scenario.key);
}

function percentile(sortedValues: number[], ratio: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil(sortedValues.length * ratio) - 1));
  return sortedValues[index];
}

function roundMetric(value: number): number {
  return Number(value.toFixed(2));
}

async function issueRequest(baseUrl: string, scenario: ScenarioDefinition, token: string): Promise<RequestResult> {
  const startedAt = performance.now();

  try {
    const response = await fetch(new URL(scenario.path, baseUrl), {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const body = await response.text();
    const durationMs = performance.now() - startedAt;

    return {
      ok: response.ok,
      status: response.status,
      durationMs,
      bytes: Buffer.byteLength(body),
      error: response.ok ? null : body.slice(0, 200),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      durationMs: performance.now() - startedAt,
      bytes: 0,
      error: error instanceof Error ? error.message : 'unknown-read-path-benchmark-error',
    };
  }
}

async function warmupScenario(baseUrl: string, scenario: ScenarioDefinition, token: string, warmup: number): Promise<void> {
  for (let index = 0; index < warmup; index++) {
    await issueRequest(baseUrl, scenario, token);
  }
}

async function runScenario(
  baseUrl: string,
  scenario: ScenarioDefinition,
  token: string,
  iterations: number,
  concurrency: number,
  warmup: number,
): Promise<ScenarioReport> {
  await warmupScenario(baseUrl, scenario, token, warmup);

  const results: RequestResult[] = [];
  let cursor = 0;
  const startedAt = performance.now();

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < iterations) {
      const current = cursor;
      cursor += 1;
      if (current >= iterations) return;
      results.push(await issueRequest(baseUrl, scenario, token));
    }
  });

  await Promise.all(workers);
  const totalDurationMs = performance.now() - startedAt;

  const durations = results.map((item) => item.durationMs).sort((left, right) => left - right);
  const bytesTotal = results.reduce((sum, item) => sum + item.bytes, 0);
  const successCount = results.filter((item) => item.ok).length;
  const failureCount = results.length - successCount;
  const statuses = Object.fromEntries(
    [...results.reduce((map, item) => map.set(String(item.status), (map.get(String(item.status)) ?? 0) + 1), new Map<string, number>())]
      .sort(([left], [right]) => Number(left) - Number(right)),
  );
  const sampleErrors = results
    .filter((item) => item.error)
    .slice(0, 5)
    .map((item) => `${item.status || 'ERR'} ${item.error}`);

  const totalLatency = durations.reduce((sum, value) => sum + value, 0);

  return {
    key: scenario.key,
    label: scenario.label,
    path: scenario.path,
    iterations,
    concurrency,
    warmup,
    totalDurationMs: roundMetric(totalDurationMs),
    requestsPerSecond: roundMetric(results.length / Math.max(totalDurationMs / 1000, 0.001)),
    successCount,
    failureCount,
    bytesTotal,
    latencyMs: {
      min: roundMetric(durations[0] ?? 0),
      avg: roundMetric(totalLatency / Math.max(durations.length, 1)),
      p50: roundMetric(percentile(durations, 0.5)),
      p95: roundMetric(percentile(durations, 0.95)),
      p99: roundMetric(percentile(durations, 0.99)),
      max: roundMetric(durations[durations.length - 1] ?? 0),
    },
    statuses,
    sampleErrors,
  };
}

function renderMarkdownReport(baseUrl: string, reports: ScenarioReport[]): string {
  const lines = [
    `# 關鍵讀路徑基線壓測`,
    '',
    `- 目標站點：${baseUrl}`,
    `- 產生時間：${new Date().toISOString()}`,
    '',
    '| 場景 | 請求數 | 並發 | 成功 | 失敗 | RPS | Avg (ms) | P95 (ms) | P99 (ms) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const report of reports) {
    lines.push(
      `| ${report.label} | ${report.iterations} | ${report.concurrency} | ${report.successCount} | ${report.failureCount} | ${report.requestsPerSecond} | ${report.latencyMs.avg} | ${report.latencyMs.p95} | ${report.latencyMs.p99} |`,
    );
  }

  lines.push('');
  lines.push('## 場景細節');
  lines.push('');

  for (const report of reports) {
    lines.push(`### ${report.label}`);
    lines.push(`- 路徑：${report.path}`);
    lines.push(`- 請求數：${report.iterations}，暖身：${report.warmup}，並發：${report.concurrency}`);
    lines.push(`- 總耗時：${report.totalDurationMs} ms，吞吐：${report.requestsPerSecond} req/s，輸出位元組：${report.bytesTotal}`);
    lines.push(`- 延遲：min ${report.latencyMs.min} / p50 ${report.latencyMs.p50} / avg ${report.latencyMs.avg} / p95 ${report.latencyMs.p95} / p99 ${report.latencyMs.p99} / max ${report.latencyMs.max} ms`);
    lines.push(`- HTTP 狀態：${Object.entries(report.statuses).map(([status, count]) => `${status}=${count}`).join(', ') || '無'}`);
    if (report.sampleErrors.length > 0) {
      lines.push(`- 錯誤樣本：${report.sampleErrors.join(' | ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const selectedScenarios = SCENARIOS.filter((scenario) => options.scenarioKeys.includes(scenario.key));
  const missingTokens = selectedScenarios
    .map((scenario) => scenario.tokenEnv)
    .filter((value, index, array) => array.indexOf(value) === index)
    .filter((envName) => !process.env[envName]?.trim());

  if (missingTokens.length > 0) {
    throw new Error(`缺少必要 token：${missingTokens.join(', ')}`);
  }

  console.log(`開始執行 ${selectedScenarios.length} 個關鍵讀路徑基線場景，目標 ${options.baseUrl}`);

  const reports: ScenarioReport[] = [];
  for (const scenario of selectedScenarios) {
    const token = process.env[scenario.tokenEnv]!.trim();
    console.log(`- 執行 ${scenario.label} (${scenario.path})`);
    reports.push(
      await runScenario(
        options.baseUrl,
        scenario,
        token,
        options.iterations,
        options.concurrency,
        options.warmup,
      ),
    );
  }

  mkdirSync(options.outputDir, { recursive: true });
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const jsonPath = path.join(options.outputDir, `read-path-baseline-${timestamp}.json`);
  const markdownPath = path.join(options.outputDir, `read-path-baseline-${timestamp}.md`);
  const markdown = renderMarkdownReport(options.baseUrl, reports);

  writeFileSync(jsonPath, JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl: options.baseUrl, reports }, null, 2));
  writeFileSync(markdownPath, markdown);

  console.log(markdown);
  console.log(`\n已輸出：${jsonPath}`);
  console.log(`已輸出：${markdownPath}`);
}

main().catch((error) => {
  console.error('[read-path-baseline] 執行失敗：', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});