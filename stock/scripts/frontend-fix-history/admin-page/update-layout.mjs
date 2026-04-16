import fs from 'fs';

const p = 'src/modules/admin/pages/AdminPage.tsx';
let code = fs.readFileSync(p, 'utf8');

const navStartStr = '<div className="admin-member-nav" role="tablist" aria-label="会员工作台分区">';
const navStartIdx = code.indexOf(navStartStr);
const endAsideIdx = code.indexOf('</aside>', navStartIdx);

const navBlock = code.slice(navStartIdx, endAsideIdx).trim();

const panelStartStr = '<section className="admin-member-rail__panel">';
const panelStartIdx = code.indexOf(panelStartStr);

code = code.substring(0, panelStartIdx) + navBlock + '\n\n                  ' + code.substring(panelStartIdx, navStartIdx).trimRight() + '\n                </aside>' + code.substring(endAsideIdx + 8);

fs.writeFileSync(p, code);
