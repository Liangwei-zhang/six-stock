const fs = require('fs');
let css = fs.readFileSync('src/admin-pearl-theme.css', 'utf8');

// Soften Shadows
css = css.replace(
  /--adm-shadow-xs: 0px 4px 24px rgba\(0, 0, 0, 0\.03\);/,
  "--adm-shadow-xs: 0px 2px 12px rgba(20, 20, 19, 0.04);"
);
css = css.replace(
  /--adm-shadow-sm: 0 0 0 1px #e8e6dc, 0px 4px 24px rgba\(0, 0, 0, 0\.05\);/,
  "--adm-shadow-sm: 0 1px 2px rgba(20, 20, 19, 0.03), 0px 4px 16px rgba(20, 20, 19, 0.04);"
);
css = css.replace(
  /--adm-shadow-md: 0 0 0 1px #e8e6dc, 0 8px 32px rgba\(0, 0, 0, 0\.06\);/,
  "--adm-shadow-md: 0 4px 6px rgba(20, 20, 19, 0.02), 0 8px 24px rgba(20, 20, 19, 0.06);"
);

// Smoother Radii
css = css.replace(
  /--adm-radius-sm: 8px;/,
  "--adm-radius-sm: 10px;"
);
css = css.replace(
  /--adm-radius-md: 12px;/,
  "--adm-radius-md: 16px;"
);
css = css.replace(
  /--adm-radius-lg: 16px;/,
  "--adm-radius-lg: 24px;"
);

// Typography polish
css = css.replace(
  /font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji';/,
  "font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji';\n  letter-spacing: -0.01em;"
);

// Panel bg adjustments to make them pop more
css = css.replace(
  /--adm-bg-card: #faf9f5; \/\* Ivory \*\//,
  "--adm-bg-card: #ffffff; /* Pure White */"
);
css = css.replace(
  /--adm-bg-card-hover: #ffffff; \/\* Pure White \*\//,
  "--adm-bg-card-hover: #faf9f5; /* Ivory hover */"
);
css = css.replace(
  /--adm-bg-shell: #f5f4ed; \/\* Parchment \*\//,
  "--adm-bg-shell: #f0eee6; /* Slightly deeper parchment to contrast white cards */"
);
css = css.replace(
  /--adm-border: #e8e6dc;/,
  "--adm-border: #e2dfd3;"
);

fs.writeFileSync('src/admin-pearl-theme.css', css);
