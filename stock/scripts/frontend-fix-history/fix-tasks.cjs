const fs = require('fs');
let txt = fs.readFileSync('src/modules/admin/pages/AdminTasksPage.tsx', 'utf8');

if (!txt.includes("const currentTab =")) {
  txt = txt.replace(
    /const location = useLocation\(\);/,
    "const location = useLocation();\n  const { hash } = location;\n  const currentTab = hash ? hash.slice(1) : 'task-pending-emails';"
  );
}

txt = txt.replace(
  /<div className=\"admin-layout\">\n\s+<AdminPanelSection\n\s+sectionId=\"task-pending-emails\"/,
  `{ (currentTab === 'task-pending-emails' || currentTab === '') && (
          <div className="admin-layout">
            <AdminPanelSection
              sectionId="task-pending-emails"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\n\s+<AdminPanelSection\n\s+sectionId=\"task-failures\"/,
  `</AdminPanelSection>
          </div>
          )}

          { currentTab === 'task-failures' && (
          <div className="admin-layout">
            <AdminPanelSection
              sectionId="task-failures"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\s+<\/div>\n\n\s+<div id=\"task-receipts\"/,
  `</AdminPanelSection>
          </div>
          )}

          { currentTab === 'task-receipts' && (
          <div id="task-receipts"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\s+<\/div>\n\n\s+<div id=\"task-outbox\"/,
  `</AdminPanelSection>
          </div>
          )}

          { currentTab === 'task-outbox' && (
          <div id="task-outbox"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\s+<\/div>\n\s+<\/div>\n\s+\)\}\n\s+<\/AdminPageFrame>/,
  `</AdminPanelSection>
          </div>
          )}
        </div>
      )}
    </AdminPageFrame>`
);

fs.writeFileSync('src/modules/admin/pages/AdminTasksPage.tsx', txt);
