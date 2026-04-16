import fs from 'fs';
let content = fs.readFileSync('src/modules/admin/pages/AdminTasksPage.tsx', 'utf-8');

const newNav = "      secondaryNav={[\n" +
"        { key: 'task-pending-emails', label: '代發郵件', description: '認領與待處理郵件隊列', targetId: 'task-pending-emails' },\n" +
"        { key: 'task-failures', label: '失敗異常', description: '失敗郵件與待確認交易', targetId: 'task-failures' },\n" +
"        { key: 'task-receipts', label: '回執任務', description: '確認、跟進與升級處理', targetId: 'task-receipts' },\n" +
"        { key: 'task-outbox', label: 'outbox任務', description: '狀態查詢、釋放鎖與重試', targetId: 'task-outbox' },\n" +
"      ]}";

content = content.replace(/secondaryNav=\{[\s\S]*?\]\}/, newNav);

fs.writeFileSync('src/modules/admin/pages/AdminTasksPage.tsx', content);
