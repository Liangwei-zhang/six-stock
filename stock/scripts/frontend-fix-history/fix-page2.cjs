const fs = require('fs');
let code = fs.readFileSync('src/modules/admin/pages/AdminPage.tsx', 'utf-8');

const shellStartRegex = /<div className="admin-workbench">\n\s*<div className="admin-overview-shell">/m;
code = code.replace(shellStartRegex,
`<div className="admin-workbench" style={{ flexDirection: "column", gap: "20px" }}>\n                <div className="admin-overview-shell" style={{ display: "block" }}>\n                  <section className="admin-overview-stage" style={{ width: "100%" }}>`);

const stageEndRegex = /<\/section>\n\n\s*<aside className="admin-overview-sidebar">/m;
code = code.replace(stageEndRegex, 
`</section>\n                </div>\n                <div className="admin-workbench" style={{ display: "flex", gap: "20px", alignItems: "flex-start" }}>\n                  <aside className="admin-overview-sidebar">`);

fs.writeFileSync('src/modules/admin/pages/AdminPage.tsx', code);
