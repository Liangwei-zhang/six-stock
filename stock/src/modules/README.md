# 模塊化導航（Phase 2）

此目錄按功能模塊集中了主要業務文件：

- `admin/`：管理端（`/admin`）頁面、關鍵元件與入口
- `subscriber/`：訂閱端（`/app`）頁面、離線同步服務與入口
- `platform/`：桌面端（`/platform`）入口

說明：
- 本輪已完成實體搬遷（不是僅 wrapper）。
- 原始路徑保留了 re-export 相容層，現有 import 不會立即中斷。
- 建議新開發優先引用 `src/modules/**` 路徑。
