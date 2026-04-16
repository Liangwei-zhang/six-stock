import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('deployment routing validation', () => {
  it('keeps nginx admin-api routing pointed at the dedicated admin backend', () => {
    const nginxConf = readFileSync(join(process.cwd(), 'ops/nginx.conf'), 'utf8');

    expect(nginxConf).toContain('upstream api_backend');
    expect(nginxConf).toContain('upstream admin_backend');
    expect(nginxConf).toContain('server api:3000;');
    expect(nginxConf).toContain('server admin_api:3001;');
    expect(nginxConf).toContain('location /api/');
    expect(nginxConf).toContain('location /admin-api/');
    expect(nginxConf).toContain('proxy_pass         http://api_backend;');
    expect(nginxConf).toContain('proxy_pass         http://admin_backend;');
  });

  it('keeps docker-compose wiring for split api + admin_api + scanner processes', () => {
    const compose = readFileSync(join(process.cwd(), 'ops/docker-compose.yml'), 'utf8');

    expect(compose).toContain('api:');
    expect(compose).toContain('admin_api:');
    expect(compose).toContain('scanner:');
    expect(compose).toContain('dist-server/server/api.js');
    expect(compose).toContain('dist-server/server/admin-api.js');
    expect(compose).toContain('dist-server/server/scanner/index.js');
    expect(compose).toContain('nginx:');
    expect(compose).toContain('- api');
    expect(compose).toContain('- admin_api');
  });
});
