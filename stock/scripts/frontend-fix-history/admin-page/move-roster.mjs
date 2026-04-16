import fs from 'fs';

const p = 'src/modules/admin/pages/AdminPage.tsx';
let code = fs.readFileSync(p, 'utf8');

// Extract the roster section
const rosterStart = '<section className="admin-overview-roster">';
const rosterEnd = '</section>';

const rosterStartIndex = code.indexOf(rosterStart);
const nextSectionClose = code.indexOf(rosterEnd, rosterStartIndex) + rosterEnd.length;

const rosterBlock = code.slice(rosterStartIndex, nextSectionClose);

// Remove roster from its current location
code = code.substring(0, rosterStartIndex) + code.substring(nextSectionClose);

// Find the target location to insert roster
const destStart = 'note={selectedUser ? `目前处理 ${selectedUser.email}，左侧切换工作线，右侧只处理一种任务。` : \'从上方会员名单选择一位会员后，再往下处理。\'}\n            >';
const insertTarget = code.indexOf(destStart) + destStart.length;

code = code.substring(0, insertTarget) + '\n              <div style={{ marginBottom: selectedUser ? 32 : 0 }}>\n                ' + rosterBlock.replace(/\n/g, '\n                ') + '\n              </div>\n' + code.substring(insertTarget);

// Remove the `AdminEmptyState` that used to prompt the user to select from the overview list, as they can now just select from the list directly above. Wait, if I do, I can just return null.
code = code.replace(
  '<AdminEmptyState description="请先从总览台的会员队列或会员名单选择一位会员。" />',
  'null // member roster is displayed above'
);

fs.writeFileSync(p, code);
