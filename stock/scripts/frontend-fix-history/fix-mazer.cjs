const fs = require('fs');
const file = 'src/modules/admin/components/AdminLayoutMazer.tsx';
let txt = fs.readFileSync(file, 'utf8');

txt = txt.replace(/key: 'operation',\n\s+label: '訊息營運中心',\n\s+summary: '分發、任務與追蹤',\n\s+icon: <NotificationOutlined \/>,\n\s+modules: \[[^\]]+\]/m,
`key: 'operation',
    label: '訊息營運中心',
    summary: '分發、任務與追蹤',
    icon: <NotificationOutlined />,
    modules: [
      {
        key: 'distribution',
        label: '訊息分發',
        description: '運行態、通道與設備',
        to: adminRoute('distribution'),
      },
      {
        key: 'tasks',
        label: '任務中心',
        description: '回執與 Outbox',
        to: adminRoute('tasks'),
      },
      {
        key: 'audit',
        label: '審計日誌',
        description: '高風險操作記錄',
        to: adminRoute('audit'),
      },
    ]`);

fs.writeFileSync(file, txt);
