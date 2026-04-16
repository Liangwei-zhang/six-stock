import html
import re
import time

from fastapi import FastAPI, Form, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from app import get_curday, predict


app = FastAPI(title="FinGPT Forecaster Web")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ForecastResponse(BaseModel):
    ticker: str
    date: str
    n_weeks: int
    use_basics: bool
    use_market_sentiment: bool
    duration_seconds: float
    provider: str = "minimax+finnhub+yfinance"
    info: str
    answer_raw: str
    positive_developments: list[str]
    potential_concerns: list[str]
    prediction: str
    analysis: str


def _extract_section(text: str, heading: str, next_headings: list[str]) -> str:
    pattern = rf"\[{re.escape(heading)}\](.*?)(?=" + "|".join(
        rf"\[{re.escape(item)}\]" for item in next_headings
    ) + r"|$)"
    match = re.search(pattern, text, flags=re.DOTALL | re.IGNORECASE)
    return match.group(1).strip() if match else ""


def _extract_bullets(section_text: str) -> list[str]:
    bullets = []
    for line in section_text.splitlines():
        stripped = line.strip()
        stripped = re.sub(r"^\d+\.\s*", "", stripped)
        stripped = re.sub(r"^[-*]\s*", "", stripped)
        if stripped:
            bullets.append(stripped)
    return bullets


def _parse_prediction_block(section_text: str) -> tuple[str, str]:
    prediction = ""
    analysis = section_text.strip()

    prediction_match = re.search(r"Prediction:\s*(.+)", section_text, flags=re.IGNORECASE)
    analysis_match = re.search(r"Analysis:\s*(.+)", section_text, flags=re.DOTALL | re.IGNORECASE)

    if prediction_match:
        prediction = prediction_match.group(1).strip()
    if analysis_match:
        analysis = analysis_match.group(1).strip()

    if not prediction and analysis:
        first_line = analysis.splitlines()[0].strip()
        prediction = first_line

    return prediction, analysis


def build_forecast_payload(
    ticker: str,
    date: str,
    n_weeks: int,
    use_basics: bool,
    use_market_sentiment: bool,
) -> ForecastResponse:
    started = time.time()
    info, answer = predict(ticker, date, n_weeks, use_basics, use_market_sentiment)
    positives_text = _extract_section(
        answer,
        "Positive Developments",
        ["Potential Concerns", "Prediction & Analysis"],
    )
    concerns_text = _extract_section(
        answer,
        "Potential Concerns",
        ["Prediction & Analysis"],
    )
    prediction_text = _extract_section(answer, "Prediction & Analysis", [])
    prediction, analysis = _parse_prediction_block(prediction_text)

    return ForecastResponse(
        ticker=ticker.upper(),
        date=date,
        n_weeks=n_weeks,
        use_basics=use_basics,
        use_market_sentiment=use_market_sentiment,
        duration_seconds=round(time.time() - started, 2),
        info=info,
        answer_raw=answer,
        positive_developments=_extract_bullets(positives_text),
        potential_concerns=_extract_bullets(concerns_text),
        prediction=prediction,
        analysis=analysis,
    )


def render_page(result_html: str = "", values: dict | None = None) -> str:
    values = values or {}
    ticker = values.get("ticker", "AAPL")
    date_value = values.get("date", get_curday())
    n_weeks = int(values.get("n_weeks", 3))
    use_basics = "checked" if values.get("use_basics", False) else ""
    use_market_sentiment = "checked" if values.get("use_market_sentiment", False) else ""
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>FinGPT Forecaster</title>
  <style>
    body {{ font-family: Arial, sans-serif; max-width: 960px; margin: 40px auto; padding: 0 16px; }}
    form {{ display: grid; gap: 12px; margin-bottom: 24px; }}
    input[type=text], input[type=number] {{ padding: 10px; font-size: 16px; }}
    label {{ font-weight: 600; }}
    button {{ padding: 12px 16px; font-size: 16px; cursor: pointer; }}
    .box {{ white-space: pre-wrap; background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; margin-top: 16px; }}
  </style>
</head>
<body>
  <h1>FinGPT Forecaster</h1>
  <p>Use Finnhub + MiniMax to generate a weekly stock outlook.</p>
  <form method="post" action="/predict">
    <div>
      <label for="ticker">Ticker</label><br>
      <input id="ticker" name="ticker" type="text" value="{ticker}">
    </div>
    <div>
      <label for="date">Date</label><br>
      <input id="date" name="date" type="text" value="{date_value}">
    </div>
    <div>
      <label for="n_weeks">Weeks of history</label><br>
      <input id="n_weeks" name="n_weeks" type="number" min="1" max="4" value="{n_weeks}">
    </div>
    <div>
      <label><input name="use_basics" type="checkbox" {use_basics}> Use latest basic financials</label>
    </div>
    <div>
      <label><input name="use_market_sentiment" type="checkbox" {use_market_sentiment}> Use structured market sentiment</label>
    </div>
    <div>
      <button type="submit">Submit</button>
    </div>
  </form>
  {result_html}
</body>
</html>"""


@app.get("/", response_class=HTMLResponse)
def home():
    return render_page()


@app.post("/predict", response_class=HTMLResponse)
def run_predict(
    ticker: str = Form(...),
    date: str = Form(...),
    n_weeks: int = Form(...),
    use_basics: bool = Form(False),
    use_market_sentiment: bool = Form(False),
):
    values = {
        "ticker": ticker,
        "date": date,
        "n_weeks": n_weeks,
        "use_basics": use_basics,
        "use_market_sentiment": use_market_sentiment,
    }
    try:
        info, answer = predict(ticker, date, n_weeks, use_basics, use_market_sentiment)
        payload = build_forecast_payload(ticker, date, n_weeks, use_basics, use_market_sentiment)
        result_html = (
            f"<h2>Information</h2><div class='box'>{html.escape(payload.info)}</div>"
            f"<h2>Response</h2><div class='box'>{html.escape(payload.answer_raw)}</div>"
        )
    except Exception as exc:
        result_html = f"<h2>Error</h2><div class='box'>{html.escape(str(exc))}</div>"
    return render_page(result_html=result_html, values=values)


@app.get("/health")
def health():
    return {"status": "ok", "service": "fingpt-forecaster-api"}


@app.get("/api/forecast", response_model=ForecastResponse)
def get_forecast(
    ticker: str = Query(...),
    date: str = Query(default_factory=get_curday),
    n_weeks: int = Query(default=3, ge=1, le=4),
    use_basics: bool = Query(default=False),
    use_market_sentiment: bool = Query(default=False),
):
    return build_forecast_payload(ticker, date, n_weeks, use_basics, use_market_sentiment)


@app.post("/api/forecast", response_model=ForecastResponse)
def post_forecast(
    ticker: str = Form(...),
    date: str = Form(default_factory=get_curday),
    n_weeks: int = Form(default=3),
    use_basics: bool = Form(default=False),
    use_market_sentiment: bool = Form(default=False),
):
    return build_forecast_payload(ticker, date, n_weeks, use_basics, use_market_sentiment)
