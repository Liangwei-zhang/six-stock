import fs from 'fs';

let content = fs.readFileSync('src/modules/admin/pages/AdminTasksPage.tsx', 'utf-8');

// Use full string replacement safely
content = content.replace(
  /eyebrow="任务中枢"\n\s*title="任务中心"\n*.*subtitle="先处理失败与积压，再回到使用者维度做定位，减少后台在大规模运营下的切换成本。"/,
  `eyebrow="任務中樞"\n      title="任務中心"\n      subtitle="先處理失敗與積壓，再回到使用者維度做定位，減少後台在大規模運營下的切換成本。"`
);

// We replace the entire secondaryNav block to be safe
const oldNav = /secondaryNav=\{\[\s*\{[^\}]+\},\s*\{[^\}]+\},\s*\{[^\}]+\},\s*\{[^\}]+\},\s*\]\}/s;

const newNav = `secondaryNav={[
        { key: 'task-pending-emails', label: '代發郵件', description: '認領與待處理郵件隊列', targetId: 'task-pending-emails' },
        { key: 'task-failures', label: '失敗異常', description: '失敗郵件與待確認交易', targetId: 'task-failures' },
        { key: 'task-receipts', label: '回執任務', description: '確認、跟進與升級處理', targetId: 'task-receipts' },
        { key: 'task-outbox', label: 'outbox任務', description: '狀態查詢、釋放鎖與重試', targetId: 'task-outbox' },
      ]}`;

content = content.replace(oldNav, newNav);

fs.writeFileSync('src/modules/admin/pages/AdminTasksPage.tsx', content);

