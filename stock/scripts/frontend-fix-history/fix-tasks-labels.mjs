import fs from 'fs';

let content = fs.readFileSync('src/modules/admin/pages/AdminTasksPage.tsx', 'utf-8');

// Use a simpler string match without regex full lines
content = content.replace(/label: '待发邮件'/, "label: '代發郵件'");
content = content.replace(/description: '认领与待 处理邮件队列'/, "description: '認領與待處理郵件隊列'");
content = content.replace(/description: '认领 与待处理邮件队列'/, "description: '認領與待處理郵件隊列'");

content = content.replace(/label: '失败异常'/, "label: '失敗異常'");
content = content.replace(/description: '失败邮件与待确 认交易'/, "description: '失敗郵件與待確認交易'");
content = content.replace(/description: '失败邮件与 待确认交易'/, "description: '失敗郵件與待確認交易'");

content = content.replace(/label: '回执任务'/, "label: '回執任務'");
content = content.replace(/description: '确认、跟进与升 级处理'/, "description: '確認、跟進與升級處理'");
content = content.replace(/description: '确认、跟进 与升级处理'/, "description: '確認、跟進與升級處理'");

content = content.replace(/label: 'Outbox 任务'/, "label: 'outbox任務'");

fs.writeFileSync('src/modules/admin/pages/AdminTasksPage.tsx', content);
