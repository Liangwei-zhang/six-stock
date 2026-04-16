/**
 * server/routes/monitoring.ts — Layer 6 監控 API
 *
 * 對應 SmartClean: app/api/monitoring.py
 * 受 Bearer Token 保護（設置 INTERNAL_TOKEN 環境變量啟用）
 *
 * GET /api/monitoring/stats   — JSON 統計（請求數、錯誤率、p95 延遲）
 * GET /api/monitoring/metrics — Prometheus 文本格式
 */

import { Router } from 'express';
import { metrics } from '../core/monitoring.js';
import { config } from '../core/config.js';
import { requireInternalBearer } from '../middleware/internalBearer.js';

const router = Router();

/** JSON 統計（對應 SmartClean GET /api/monitoring/stats） */
router.get('/stats', requireInternalBearer, (_req, res) => {
  const stats = metrics.getStats();
  const allEndpoints = Object.values(stats.endpoints as Record<string, any>);
  res.json({
    requests:       allEndpoints.reduce((s, d) => s + d.requests, 0),
    errors:         allEndpoints.reduce((s, d) => s + d.errors,   0),
    uptime_seconds: stats.uptime_seconds,
    endpoints:      stats.endpoints,
    timestamp:      stats.timestamp,
  });
});

/** Prometheus 文本格式（對應 SmartClean GET /api/monitoring/metrics） */
router.get('/metrics', requireInternalBearer, (_req, res) => {
  res.type('text/plain').send(metrics.prometheusFormat('stock_signal'));
});

/** 重置指標（僅開發/測試環境使用） */
router.post('/reset', requireInternalBearer, (_req, res) => {
  if (config.NODE_ENV === 'production') {
    res.status(403).json({ error: 'Metric reset is disabled in production' });
    return;
  }
  metrics.reset();
  res.json({ ok: true, message: 'Metrics reset complete' });
});

export default router;
