## 前端修補腳本歷史

這個目錄保留先前多次手動修補前端時使用的一次性 Node 腳本。

- 這些腳本不是正式建置流程的一部分。
- 它們不會在瀏覽器端執行，也不會被 `package.json` scripts 自動呼叫。
- 保留它們是為了讓目前的版面、文案與導航調整可以追溯回原始修補過程。

### 版面與樣式

- `fix.cjs`: 為 `src/admin-pearl-theme.css` 的 `.admin-overview-shell` 補上 flex 版面屬性。
- `fix-theme.js`: 微調 `src/admin-pearl-theme.css` 的陰影、圓角、字體與卡片色彩。
- `fix-overview.js`: 將 `src/admin-pearl-theme.css` 的 overview 版面由雙欄改為單欄。
- `fix-page.cjs`: 重整 `src/modules/admin/pages/AdminPage.tsx` 的 overview 結構。
- `fix-page2.cjs`: 追加調整 `src/modules/admin/pages/AdminPage.tsx` 的 workbench 排版。

### 導航與模組整理

- `fix-mazer.cjs`: 重組 `src/modules/admin/components/AdminLayoutMazer.tsx` 的營運中心導航。
- `fix-audit.cjs`: 為 `src/modules/admin/pages/AdminAuditPage.tsx` 補上 hash 導航切換。
- `fix-dist.cjs`: 為 `src/modules/admin/pages/AdminDistributionPage.tsx` 補上分頁式區塊切換。
- `fix-tasks.cjs`: 為 `src/modules/admin/pages/AdminTasksPage.tsx` 補上 hash 導航切換。

### 任務中心文案疊代

- `fix-tasks-labels.mjs`: 第一輪任務中心標籤繁體化修補。
- `fix-tasks-labels2.mjs`: 第二輪標題文字繁體化修補。
- `fix-tasks-labels3.mjs`: 第三輪任務中心主文案與 secondary nav 重寫。
- `fix-tasks-labels4.mjs`: 第四輪 secondary nav 文案定稿。

### 使用原則

- 如需理解目前前端為什麼長成這樣，先看對應頁面檔案中的歷史註記，再回到這些腳本。
- 若未來要再調整相同區塊，請直接修改正式前端原始碼，不要再堆新的 `fix-*` 到根目錄。

### AdminPage 歷史素材

- `admin-page/move-roster.mjs`: 嘗試把會員名單區塊從 overview 下方移到 detail 區塊上方。
- `admin-page/move-roster2.mjs`: 空白檔，應是第二輪嘗試前留下的佔位稿。
- `admin-page/move-roster3.mjs`: 另一版會員名單搬移腳本，改用 `user-detail` 區塊作為插入點。
- `admin-page/rewrite.cjs`: 針對 `AdminDistributionPage.tsx` 的中途重寫草稿，目前內容未完成。
- `admin-page/update-layout.mjs`: 重排 `AdminPage.tsx` 側欄 rail 與 member nav 的相對位置。
- `admin-page/temp-rail.tsx`: `AdminPage` 會員 rail 的 JSX 片段快照。
- `admin-page/temp-old-AdminPage.tsx`: 較早版本的 `AdminPage.tsx` 完整快照。

### Theme 快照

- `theme/temp-css-head.css`: `src/admin-pearl-theme.css` 前段設計 token 與外殼樣式快照。