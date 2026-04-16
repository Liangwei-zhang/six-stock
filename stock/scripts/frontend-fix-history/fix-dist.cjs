const fs = require('fs');
let text = fs.readFileSync('src/modules/admin/pages/AdminDistributionPage.tsx', 'utf8');

// Make the changes with simple replace functions!

// 1
text = text.replace(
  '<AdminPanelSection\n            sectionId="distribution-runtime"',
  `{(['distribution-runtime', 'distribution-summary', 'distribution-manual', ''].includes(currentTab)) && (
            <>
            <AdminPanelSection
              sectionId="distribution-runtime"`
);

// 2
text = text.replace(
  '</AdminPanelSection>\n          </div>\n\n          <div className="admin-grid-2">\n            <div className="admin-layout admin-layout--stacked">\n              <AdminPanelSection\n                sectionId="distribution-devices"',
  `</AdminPanelSection>
            </>
          )}

          {currentTab === 'distribution-devices' && (
          <div className="admin-grid-2">
            <div className="admin-layout admin-layout--stacked">
              <AdminPanelSection
                sectionId="distribution-devices"`
);

// 3
text = text.replace(
  '</AdminPanelSection>\n            </div>\n\n            <div className="admin-layout admin-layout--stacked">\n              <AdminPanelSection\n                sectionId="distribution-outbox"',
  `</AdminPanelSection>
            </div>
          </div>
          )}

          {currentTab === 'distribution-outbox' && (
          <div className="admin-grid-2">
            <div className="admin-layout admin-layout--stacked">
              <AdminPanelSection
                sectionId="distribution-outbox"`
);

// 4
text = text.replace(
  '</AdminPanelSection>\n\n              <AdminPanelSection\n                sectionId="distribution-receipts"',
  `</AdminPanelSection>
            </div>
          </div>
          )}

          {currentTab === 'distribution-receipts' && (
          <div className="admin-grid-2">
            <div className="admin-layout admin-layout--stacked">
              <AdminPanelSection
                sectionId="distribution-receipts"`
);

// 5
text = text.replace(
  '</AdminPanelSection>\n            </div>\n          </div>\n        </div>\n      )\n    </AdminPageFrame>\n  );\n}',
  `</AdminPanelSection>\n            </div>\n          </div>\n          )}\n        </div>\n      )\n    </AdminPageFrame>\n  );\n}`
);

fs.writeFileSync('src/modules/admin/pages/AdminDistributionPage.tsx', text);
