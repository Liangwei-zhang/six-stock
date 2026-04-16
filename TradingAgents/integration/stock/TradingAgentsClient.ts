export type TradingAgentsJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";

export interface TradingAgentsJob {
  job_id: string;
  request_id: string;
  status: TradingAgentsJobStatus;
  ticker: string;
  analysis_date: string;
  selected_analysts: string[];
  attempt_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: {
    code: string | null;
    message: string;
    retryable: boolean;
  } | null;
}

export interface SubmitTradingAgentsJobRequest {
  request_id: string;
  ticker: string;
  analysis_date: string;
  publish_video?: boolean;
  video_privacy_status?: "public" | "unlisted" | "private";
  selected_analysts?: Array<"market" | "social" | "news" | "fundamentals">;
  debug?: boolean;
  config_overrides?: {
    llm_provider?: string;
    deep_think_llm?: string;
    quick_think_llm?: string;
    backend_url?: string;
    output_language?: string;
    max_debate_rounds?: number;
    max_risk_discuss_rounds?: number;
    data_vendors?: Record<string, string>;
    tool_vendors?: Record<string, string>;
  };
}

export interface TradingAgentsAnalyzeResponse {
  request_id: string;
  status: "succeeded";
  ticker: string;
  analysis_date: string;
  selected_analysts: string[];
  llm_provider: string;
  deep_model: string;
  quick_model: string;
  output_language?: string | null;
  final_action: string;
  final_decision_text?: string | null;
  market_summary?: string | null;
  sentiment_summary?: string | null;
  news_summary?: string | null;
  fundamentals_summary?: string | null;
  investment_debate_summary?: string | null;
  risk_debate_summary?: string | null;
  duration_ms: number;
  token_usage: {
    llm_calls: number;
    tool_calls: number;
    tokens_in: number;
    tokens_out: number;
  };
}

export interface StockAnalysisProjection {
  request_id: string;
  job_id: string;
  ticker: string;
  analysis_date: string;
  tradingagents_status: TradingAgentsJobStatus;
  completed_at: string | null;
  final_action: string | null;
  decision_summary: string | null;
  market_summary: string | null;
  sentiment_summary: string | null;
  news_summary: string | null;
  fundamentals_summary: string | null;
  investment_debate_summary: string | null;
  risk_debate_summary: string | null;
  llm_provider: string | null;
  deep_model: string | null;
  quick_model: string | null;
  duration_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  trace_uri?: string | null;
  result_payload: TradingAgentsAnalyzeResponse | null;
  youtube_video_id?: string | null;
  youtube_url?: string | null;
}

export type StockProjectionState = "pending" | "succeeded" | "failed" | "not_found";

export interface StockProjectionPollResult {
  state: StockProjectionState;
  httpStatus: number;
  payload: StockAnalysisProjection | null;
}

export interface TradingAgentsClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  defaultHeaders?: Record<string, string>;
}

export interface WaitForTerminalOptions {
  timeoutMs?: number;
  initialIntervalMs?: number;
  maxIntervalMs?: number;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class TradingAgentsClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: TradingAgentsClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  async submitJob(payload: SubmitTradingAgentsJobRequest): Promise<TradingAgentsJob> {
    const response = await this.fetchImpl(`${this.baseUrl}/jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...this.defaultHeaders,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      throw new Error(`TradingAgents submit failed with HTTP ${response.status}`);
    }

    return (await response.json()) as TradingAgentsJob;
  }

  async getStockResultByRequestId(requestId: string): Promise<StockProjectionPollResult> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/jobs/by-request/${encodeURIComponent(requestId)}/stock-result`,
      {
        method: "GET",
        headers: this.defaultHeaders,
      },
    );

    if (response.status === 404) {
      return {
        state: "not_found",
        httpStatus: 404,
        payload: null,
      };
    }

    const payload = (await response.json()) as StockAnalysisProjection;
    if (response.status === 202) {
      return {
        state: "pending",
        httpStatus: 202,
        payload,
      };
    }

    if (response.status === 409) {
      return {
        state: "failed",
        httpStatus: 409,
        payload,
      };
    }

    if (response.status !== 200) {
      throw new Error(`TradingAgents stock result failed with HTTP ${response.status}`);
    }

    return {
      state: "succeeded",
      httpStatus: 200,
      payload,
    };
  }

  async waitForTerminalStockResult(
    requestId: string,
    options: WaitForTerminalOptions = {},
  ): Promise<StockProjectionPollResult> {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const initialIntervalMs = options.initialIntervalMs ?? 2_000;
    const maxIntervalMs = options.maxIntervalMs ?? 15_000;
    const deadline = Date.now() + timeoutMs;
    let intervalMs = initialIntervalMs;

    while (true) {
      const pollResult = await this.getStockResultByRequestId(requestId);
      if (pollResult.state !== "pending") {
        return pollResult;
      }

      if (Date.now() >= deadline) {
        return pollResult;
      }

      await sleep(intervalMs);
      intervalMs = Math.min(maxIntervalMs, Math.floor(intervalMs * 1.5));
    }
  }
}