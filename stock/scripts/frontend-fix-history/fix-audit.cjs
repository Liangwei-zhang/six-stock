const fs = require('fs');
let txt = fs.readFileSync('src/modules/admin/pages/AdminAuditPage.tsx', 'utf8');

if (!txt.includes("const currentTab =")) {
  txt = txt.replace(
    /const location = useLocation\(\);/,
    "const location = useLocation();\n  const { hash } = location;\n  const currentTab = hash ? hash.slice(1) : 'audit-filters';"
  );
}

txt = txt.replace(
  /<div className="admin-section-stack">\n\s*<AdminPanelSection\n\s*sectionId="audit-filters"/,
  `      <div className="admin-section-stack">
        { (currentTab === 'audit-filters' || currentTab === '') && (
        <AdminPanelSection
          sectionId="audit-filters"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\n\s*<AdminPanelSection\n\s*sectionId="audit-results"/,
  `</AdminPanelSection>
        )}

        { currentTab === 'audit-results' && (
        <AdminPanelSection
          sectionId="audit-results"`
);

txt = txt.replace(
  /<\/AdminPanelSection>\n\s*<\/div>\n\s*<\/AdminPageFrame>/,
  `</AdminPanelSection>
        )}
      </div>
    </AdminPageFrame>`
);

fs.writeFileSync('src/modules/admin/pages/AdminAuditPage.tsx', txt);
