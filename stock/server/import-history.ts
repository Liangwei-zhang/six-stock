import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { spawn } from 'child_process';
import { pool, transaction } from './db/pool.js';
import { validateOhlcvRow } from './services/ohlcvGuards.js';

type CliOptions = {
  file: string;
  zipEntry: string;
  batchSize: number;
  timeframe: string;
  useAdjClose: boolean;
  dryRun: boolean;
  skipLines: number;
};

type OhlcvRow = {
  symbol: string;
  ts: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
};

type OhlcvAnomalyRow = {
  source: string;
  symbol: string | null;
  ts: string | null;
  lineNo: number | null;
  reason: string;
  rawLine: string | null;
};

const DEFAULT_OPTIONS: CliOptions = {
  file: '',
  zipEntry: 'history.csv',
  batchSize: 2_000,
  timeframe: '1d',
  useAdjClose: false,
  dryRun: false,
  skipLines: 0,
};

function parseArgs(argv: string[]): CliOptions {
  const options = { ...DEFAULT_OPTIONS };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (arg === '--file' && next) {
      options.file = next;
      i += 1;
      continue;
    }
    if (arg === '--zip-entry' && next) {
      options.zipEntry = next;
      i += 1;
      continue;
    }
    if (arg === '--batch' && next) {
      options.batchSize = Math.max(100, Number.parseInt(next, 10) || DEFAULT_OPTIONS.batchSize);
      i += 1;
      continue;
    }
    if (arg === '--tf' && next) {
      options.timeframe = next;
      i += 1;
      continue;
    }
    if (arg === '--use-adj-close') {
      options.useAdjClose = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--skip-lines' && next) {
      options.skipLines = Math.max(0, Number.parseInt(next, 10) || 0);
      i += 1;
      continue;
    }
  }

  if (!options.file) {
    throw new Error('Missing --file <path-to-history.csv|history.csv.zip>');
  }

  return options;
}

function normalizeInputPath(input: string): string {
  if (/^[A-Za-z]:\\/.test(input)) {
    const drive = input[0].toLowerCase();
    const rest = input.slice(2).replace(/\\/g, '/');
    return `/mnt/${drive}${rest}`;
  }
  return input;
}

function createInputStream(filePath: string, zipEntry: string): NodeJS.ReadableStream {
  if (filePath.toLowerCase().endsWith('.zip')) {
    const extractor = spawn(
      'sh',
      [
        '-lc',
        `
if command -v python3 >/dev/null 2>&1; then
  python3 - "$1" "$2" <<'PY'
import sys, zipfile
archive_path = sys.argv[1]
entry_name = sys.argv[2]
with zipfile.ZipFile(archive_path, 'r') as zf:
    with zf.open(entry_name, 'r') as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            sys.stdout.buffer.write(chunk)
PY
else
  unzip -p "$1" "$2"
fi
        `,
        'sh',
        filePath,
        zipEntry,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );

    return extractor.stdout;
  }

  return fs.createReadStream(filePath, { encoding: 'utf8' });
}

function parseCsvLine(line: string): string[] {
  return line.split(',');
}

function isFiniteNumber(value: string): boolean {
  const num = Number.parseFloat(value);
  return Number.isFinite(num);
}

async function flushBatch(rows: OhlcvRow[], timeframe: string, dryRun: boolean): Promise<void> {
  if (rows.length === 0 || dryRun) return;

  const uniqueSymbols = Array.from(new Set(rows.map(row => row.symbol)));

  await transaction(async client => {
    await client.query(
      `INSERT INTO symbols (symbol, name, is_active)
       SELECT symbol, name, is_active
       FROM UNNEST($1::text[], $2::text[], $3::boolean[]) AS t(symbol, name, is_active)
       ON CONFLICT (symbol) DO NOTHING`,
      [
        uniqueSymbols,
        uniqueSymbols,
        uniqueSymbols.map(() => true),
      ],
    );

    await client.query(
      `INSERT INTO ohlcv (symbol, ts, tf, o, h, l, c, v)
       SELECT *
       FROM UNNEST(
         $1::text[],
         $2::timestamptz[],
         $3::text[],
         $4::numeric[],
         $5::numeric[],
         $6::numeric[],
         $7::numeric[],
         $8::bigint[]
       )
       ON CONFLICT (symbol, tf, ts) DO UPDATE
       SET
         o = EXCLUDED.o,
         h = EXCLUDED.h,
         l = EXCLUDED.l,
         c = EXCLUDED.c,
         v = EXCLUDED.v`,
      [
        rows.map(row => row.symbol),
        rows.map(row => row.ts),
        rows.map(() => timeframe),
        rows.map(row => row.o),
        rows.map(row => row.h),
        rows.map(row => row.l),
        rows.map(row => row.c),
        rows.map(row => row.v),
      ],
    );
  });
}

async function upsertSingleRow(row: OhlcvRow, timeframe: string): Promise<void> {
  await transaction(async client => {
    await client.query(
      `INSERT INTO symbols (symbol, name, is_active)
       VALUES ($1, $1, true)
       ON CONFLICT (symbol) DO NOTHING`,
      [row.symbol],
    );

    await client.query(
      `INSERT INTO ohlcv (symbol, ts, tf, o, h, l, c, v)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (symbol, tf, ts) DO UPDATE
       SET
         o = EXCLUDED.o,
         h = EXCLUDED.h,
         l = EXCLUDED.l,
         c = EXCLUDED.c,
         v = EXCLUDED.v`,
      [row.symbol, row.ts, timeframe, row.o, row.h, row.l, row.c, row.v],
    );
  });
}

async function flushAnomalyBatch(rows: OhlcvAnomalyRow[], dryRun: boolean): Promise<void> {
  if (rows.length === 0 || dryRun) return;
  await pool.query(
    `INSERT INTO ohlcv_anomalies (source, symbol, ts, line_no, reason, raw_line)
     SELECT *
     FROM UNNEST(
       $1::text[],
       $2::text[],
       $3::timestamptz[],
       $4::bigint[],
       $5::text[],
       $6::text[]
     )`,
    [
      rows.map(row => row.source),
      rows.map(row => row.symbol),
      rows.map(row => row.ts),
      rows.map(row => row.lineNo),
      rows.map(row => row.reason),
      rows.map(row => row.rawLine),
    ],
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const inputPath = normalizeInputPath(options.file);

  if (!inputPath.startsWith('/mnt/') && !path.isAbsolute(inputPath)) {
    throw new Error(`Unsupported file path: ${options.file}`);
  }

  console.log(`[import-history] source=${inputPath}`);
  console.log(`[import-history] timeframe=${options.timeframe} batch=${options.batchSize} close=${options.useAdjClose ? 'Adj Close' : 'Close'} dryRun=${options.dryRun}`);

  const stream = createInputStream(inputPath, options.zipEntry);
  const rl = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  let lineNo = 0;
  let importedRows = 0;
  let skippedRows = 0;
  let batch: OhlcvRow[] = [];
  let anomalyBatch: OhlcvAnomalyRow[] = [];
  let batchLineStart = 2;

  for await (const rawLine of rl) {
    lineNo += 1;
    const line = rawLine.trim();
    if (!line) continue;

    if (lineNo === 1) {
      const header = line.toLowerCase();
      if (!header.startsWith('date,open,high,low,close,adj close,volume,symbol')) {
        throw new Error(`Unexpected CSV header: ${line}`);
      }
      continue;
    }

    if (options.skipLines > 0 && lineNo <= options.skipLines) {
      continue;
    }

    const parts = parseCsvLine(line);
    if (parts.length < 8) {
      skippedRows += 1;
      anomalyBatch.push({
        source: 'import-history',
        symbol: null,
        ts: null,
        lineNo: lineNo,
        reason: 'invalid-csv-columns',
        rawLine: line.slice(0, 2000),
      });
      continue;
    }

    const [date, open, high, low, close, adjClose, volume, symbol] = parts;
    const px = options.useAdjClose ? adjClose : close;

    if (!symbol || !date || !isFiniteNumber(open) || !isFiniteNumber(high) || !isFiniteNumber(low) || !isFiniteNumber(px) || !isFiniteNumber(volume)) {
      skippedRows += 1;
      anomalyBatch.push({
        source: 'import-history',
        symbol: symbol ? symbol.trim().toUpperCase() : null,
        ts: date ? `${date}T00:00:00Z` : null,
        lineNo: lineNo,
        reason: 'invalid-numeric-or-required-field',
        rawLine: line.slice(0, 2000),
      });
      continue;
    }

    const o = Number.parseFloat(open);
    const h = Number.parseFloat(high);
    const l = Number.parseFloat(low);
    const c = Number.parseFloat(px);
    const v = Number.parseInt(volume, 10);

    const validation = validateOhlcvRow({
      symbol: symbol.trim().toUpperCase(),
      ts: `${date}T00:00:00Z`,
      o,
      h,
      l,
      c,
      v,
    });

    if (!validation.ok) {
      skippedRows += 1;
      anomalyBatch.push({
        source: 'import-history',
        symbol: symbol.trim().toUpperCase(),
        ts: `${date}T00:00:00Z`,
        lineNo: lineNo,
        reason: validation.reason ?? "unknown",
        rawLine: line.slice(0, 2000),
      });
      continue;
    }

    batch.push({
      symbol: symbol.trim().toUpperCase(),
      ts: `${date}T00:00:00Z`,
      o,
      h,
      l,
      c,
      v,
    });

    if (batch.length === 1) {
      batchLineStart = lineNo;
    }

    if (batch.length >= options.batchSize) {
      try {
        await flushBatch(batch, options.timeframe, options.dryRun);
        importedRows += batch.length;
      } catch (err) {
        console.warn(`[import-history] batch-fallback line=${batchLineStart} size=${batch.length} reason=${err instanceof Error ? err.message : String(err)}`);
        for (const [index, row] of batch.entries()) {
          try {
            await upsertSingleRow(row, options.timeframe);
            importedRows += 1;
          } catch (singleErr) {
            skippedRows += 1;
            anomalyBatch.push({
              source: 'import-history',
              symbol: row.symbol,
              ts: row.ts,
              lineNo: batchLineStart + index,
              reason: singleErr instanceof Error ? singleErr.message : String(singleErr),
              rawLine: null,
            });
            console.warn(
              `[import-history] skipped-bad-row line=${batchLineStart + index} symbol=${row.symbol} ts=${row.ts} reason=${singleErr instanceof Error ? singleErr.message : String(singleErr)}`,
            );
          }
        }
      }
      if (anomalyBatch.length >= options.batchSize) {
        await flushAnomalyBatch(anomalyBatch, options.dryRun);
        anomalyBatch = [];
      }
      console.log(`[import-history] imported=${importedRows} skipped=${skippedRows} line=${lineNo}`);
      batch = [];
    }
  }

  if (batch.length > 0) {
    try {
      await flushBatch(batch, options.timeframe, options.dryRun);
      importedRows += batch.length;
    } catch (err) {
      console.warn(`[import-history] batch-fallback line=${batchLineStart} size=${batch.length} reason=${err instanceof Error ? err.message : String(err)}`);
      for (const [index, row] of batch.entries()) {
        try {
          await upsertSingleRow(row, options.timeframe);
          importedRows += 1;
        } catch (singleErr) {
          skippedRows += 1;
          anomalyBatch.push({
            source: 'import-history',
            symbol: row.symbol,
            ts: row.ts,
            lineNo: batchLineStart + index,
            reason: singleErr instanceof Error ? singleErr.message : String(singleErr),
            rawLine: null,
          });
          console.warn(
            `[import-history] skipped-bad-row line=${batchLineStart + index} symbol=${row.symbol} ts=${row.ts} reason=${singleErr instanceof Error ? singleErr.message : String(singleErr)}`,
          );
        }
      }
    }
  }

  if (anomalyBatch.length > 0) {
    await flushAnomalyBatch(anomalyBatch, options.dryRun);
  }

  console.log(`[import-history] done imported=${importedRows} skipped=${skippedRows}`);
}

main()
  .catch(err => {
    console.error('[import-history] failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
