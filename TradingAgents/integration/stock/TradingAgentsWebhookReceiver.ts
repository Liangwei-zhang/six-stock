import type { StockAnalysisProjection, TradingAgentsJobStatus } from "./TradingAgentsClient";

export interface TradingAgentsTerminalWebhookEvent {
  event: "job_terminal";
  delivered_at: string;
  projection: StockAnalysisProjection;
}

export interface TradingAgentsWebhookReceiverOptions {
  expectedBearerToken?: string;
}

export interface TradingAgentsWebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  body: string | unknown;
  receivedAt?: string;
}

export interface TradingAgentsAnalysisRecordWebhookUpsert {
  request_id: string;
  job_id: string;
  ticker: string;
  analysis_date: string;
  tradingagents_status: TradingAgentsJobStatus;
  final_action: string | null;
  decision_summary: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  result_payload: StockAnalysisProjection["result_payload"];
  last_webhook_received_at: string;
  youtube_video_id?: string | null;
  youtube_url?: string | null;
}

export interface TradingAgentsPersistedAnalysisRecord {
  request_id: string;
  job_id: string;
  last_webhook_received_at: string | null;
}

export interface TradingAgentsWebhookHandlingResult {
  event: TradingAgentsTerminalWebhookEvent;
  upsert: TradingAgentsAnalysisRecordWebhookUpsert;
}

const TERMINAL_EVENT = "job_terminal";

export function assertTradingAgentsWebhookHeaders(
  headers: Record<string, string | string[] | undefined>,
  options: TradingAgentsWebhookReceiverOptions = {},
): void {
  const eventName = readHeader(headers, "x-tradingagents-event");
  if (eventName !== TERMINAL_EVENT) {
    throw new Error(
      `unexpected TradingAgents webhook event: ${eventName ?? "missing"}`,
    );
  }

  if (!options.expectedBearerToken) {
    return;
  }

  const authorization = readHeader(headers, "authorization");
  const expectedValue = `Bearer ${options.expectedBearerToken}`;
  if (authorization !== expectedValue) {
    throw new Error("invalid TradingAgents webhook authorization header");
  }
}

export function parseTradingAgentsWebhookEvent(
  body: string | unknown,
): TradingAgentsTerminalWebhookEvent {
  const parsedBody = typeof body === "string" ? JSON.parse(body) : body;
  assertRecord(parsedBody, "TradingAgents webhook body must be an object");
  assertStringField(parsedBody.event, "event");
  if (parsedBody.event !== TERMINAL_EVENT) {
    throw new Error(`unexpected TradingAgents webhook event: ${parsedBody.event}`);
  }
  assertStringField(parsedBody.delivered_at, "delivered_at");
  assertRecord(parsedBody.projection, "projection must be an object");

  const projection = parsedBody.projection;
  assertStringField(projection.request_id, "projection.request_id");
  assertStringField(projection.job_id, "projection.job_id");
  assertStringField(projection.ticker, "projection.ticker");
  assertStringField(projection.analysis_date, "projection.analysis_date");
  assertStringField(
    projection.tradingagents_status,
    "projection.tradingagents_status",
  );

  return parsedBody as TradingAgentsTerminalWebhookEvent;
}

export function shouldApplyTradingAgentsWebhook(
  event: TradingAgentsTerminalWebhookEvent,
  currentRecord: TradingAgentsPersistedAnalysisRecord | null | undefined,
): boolean {
  if (!currentRecord || !currentRecord.last_webhook_received_at) {
    return true;
  }

  const incomingTimestamp = Date.parse(event.delivered_at);
  const currentTimestamp = Date.parse(currentRecord.last_webhook_received_at);
  if (!Number.isNaN(incomingTimestamp) && !Number.isNaN(currentTimestamp)) {
    return incomingTimestamp > currentTimestamp;
  }

  if (Number.isNaN(currentTimestamp)) {
    return true;
  }

  return currentRecord.job_id === event.projection.job_id;
}

export function toTradingAgentsWebhookUpsert(
  event: TradingAgentsTerminalWebhookEvent,
  receivedAt: string = event.delivered_at,
): TradingAgentsAnalysisRecordWebhookUpsert {
  const projection = event.projection;

  return {
    request_id: projection.request_id,
    job_id: projection.job_id,
    ticker: projection.ticker,
    analysis_date: projection.analysis_date,
    tradingagents_status: projection.tradingagents_status,
    final_action: projection.final_action,
    decision_summary: projection.decision_summary,
    completed_at: projection.completed_at,
    error_code: projection.error_code,
    error_message: projection.error_message,
    result_payload: projection.result_payload,
    youtube_video_id: projection.youtube_video_id,
    youtube_url: projection.youtube_url,
    last_webhook_received_at: receivedAt,
  };
}

export function handleTradingAgentsWebhook(
  request: TradingAgentsWebhookRequest,
  options: TradingAgentsWebhookReceiverOptions = {},
): TradingAgentsWebhookHandlingResult {
  assertTradingAgentsWebhookHeaders(request.headers, options);
  const event = parseTradingAgentsWebhookEvent(request.body);

  return {
    event,
    upsert: toTradingAgentsWebhookUpsert(
      event,
      request.receivedAt ?? event.delivered_at,
    ),
  };
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  targetHeader: string,
): string | undefined {
  const normalizedTarget = targetHeader.toLowerCase();
  for (const [headerName, headerValue] of Object.entries(headers)) {
    if (headerName.toLowerCase() !== normalizedTarget) {
      continue;
    }

    if (Array.isArray(headerValue)) {
      const firstValue = headerValue.find((value) => value.trim().length > 0);
      return firstValue?.trim();
    }

    return headerValue?.trim();
  }

  return undefined;
}

function assertRecord(
  value: unknown,
  message: string,
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(message);
  }
}

function assertStringField(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
}