import fs from 'fs';

let content = fs.readFileSync('src/modules/admin/pages/AdminTasksPage.tsx', 'utf-8');

content = content.replace(/title="待发邮件队列"/, 'title="代發郵件"');
content = content.replace(/title="失败与异常任务"/, 'title="失敗異常"');
content = content.replace(/title="回执确认任务"/, 'title="回執任務"');
content = content.replace(/title="Outbox 任务"/, 'title="outbox任務"');

fs.writeFileSync('src/modules/admin/pages/AdminTasksPage.tsx', content);

