import fs from 'fs';

const p = 'src/modules/admin/pages/AdminPage.tsx';
let code = fs.readFileSync(p, 'utf8');

const s1 = '<section className="admin-overview-roster">';
const e1 = '                </section>';

const i1 = code.indexOf(s1);
const i2 = code.indexOf(e1, i1) + e1.length;

if (i1 === -1 || i2 === -1) {
  console.log("Could not find roster section");
  process.exit(1);
}

const rosterBlock = code.slice(i1, i2);
code = code.substring(0, i1) + code.substring(i2);

const destMatch = '          <AdminPanelSection\n            sectionId="user-detail"';

const i3 = code.indexOf(destMatch);
if (i3 === -1) {
  console.log("Could not find destination marker", i3);
  process.exit(1);
}

// Need to find where the `AdminPanelSection` closing `>` is to insert the block *inside* it.
// Let's insert exactly before `{detailLoading ? (` within user-detail.
const target2 = '{detailLoading ? (';
const insertSpot = code.indexOf(target2, i3);

if (insertSpot === -1) {
  console.log("Could not find detailLoading marker");
  process.exit(1);
}

const wrappedBlock = '            {/* 会员名单统一提至工作台上方 */}\n            <div style={{ marginBottom: selectedUser ? 24 : 0 }}>\n              ' + rosterBlock.split('\n').join('\n  ') + '\n            </div>\n\n            ';

code = code.substring(0, insertSpot) + wrappedBlock + code.substring(insertSpot);

// remove the empty state
code = code.replace(
  '<AdminEmptyState description="请先从总览台的会员队列或会员名单选择一位会员。" />',
  'null /* AdminEmptyState replaced by table above */'
);

fs.writeFileSync(p, code);
console.log("Done");
