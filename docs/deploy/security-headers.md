# Security headers for the SPA (SECURITY M3)

The API sets its own headers with `@fastify/helmet` (`nosniff`, `no-referrer`,
`X-Frame-Options: DENY`, HSTS in production). The SPA must send the same set from
whatever serves its static files.

`web/public/_headers` covers Netlify / Cloudflare Pages style hosts. For nginx and
Caddy, use one of the snippets below. Keep the CSP in sync with
`web/vite.config.ts` (dev) — production drops `'unsafe-inline'` from `script-src`.

## nginx

```nginx
server {
  listen 443 ssl;
  server_name gallery.example.com;

  root /srv/template-gallery/web/dist;
  index index.html;

  add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" always;
  add_header X-Content-Type-Options nosniff always;
  add_header X-Frame-Options DENY always;
  add_header Referrer-Policy no-referrer always;
  add_header Strict-Transport-Security "max-age=15552000; includeSubDomains" always;

  # SPA history fallback
  location / {
    try_files $uri $uri/ /index.html;
  }

  # Same-origin API (no CORS needed)
  location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

## Caddy

```caddyfile
gallery.example.com {
  root * /srv/template-gallery/web/dist
  encode gzip

  header {
    Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    X-Content-Type-Options nosniff
    X-Frame-Options DENY
    Referrer-Policy no-referrer
    Strict-Transport-Security "max-age=15552000; includeSubDomains"
    -Server
  }

  handle /api/* {
    reverse_proxy 127.0.0.1:3000
  }

  try_files {path} /index.html
  file_server
}
```

## Notes

- `frame-ancestors 'none'` supersedes `X-Frame-Options: DENY` in modern browsers;
  both are sent for older ones.
- `style-src 'unsafe-inline'` is required because components use inline `style`
  attributes; `script-src` stays strict in production.
- The preview iframe is `srcdoc` with `sandbox=""`, so this CSP does not (and
  must not) apply to template content; the preview relies on its own injected
  `<meta http-equiv="Content-Security-Policy">` from `api/src/preview.ts`.
- Cookies use the `__Host-` prefix when `NODE_ENV=production`; that requires
  HTTPS, `Path=/`, and no `Domain` attribute, which the snippets above satisfy.
