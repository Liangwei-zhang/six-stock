const fs = require('fs');
let code = fs.readFileSync('src/modules/admin/pages/AdminPage.tsx', 'utf-8');

// The layout right now is:
// <div className="admin-workbench">
//   <div className="admin-overview-shell">
//     <section className="admin-overview-stage">
//       ...
//     </section>
//     <aside className="admin-overview-sidebar">
//       ...
//     </aside>
//   </div>
//   <section className="admin-overview-roster">
//     ...
//   </section>
// </div>

const stageRegex = /<section className="admin-overview-stage">([\s\S]*?)<\/section>\n\n\s*<aside className="admin-overview-sidebar">/m;
code = code.replace(stageRegex, 
`</section>\n                </div>\n                <div className="admin-workbench">\n                  <aside className="admin-overview-sidebar">`);

const shellStartRegex = /<div className="admin-workbench">\n\s*<div className="admin-overview-shell">/m;
code = code.replace(shellStartRegex,
`<div className="admin-workbench-stack">\n                <div className="admin-overview-shell" style={{ width: "100%" }}>\n                  <section className="admin-overview-stage" style={{ width: "100%" }}>`);

fs.writeFileSync('src/modules/admin/pages/AdminPage.tsx', code);
