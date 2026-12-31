# Behind a reverse proxy

In `.env`, set `PUBLIC_URL` to the `https://` address and `TRUSTED_PROXIES=1`. The proxy must pass on the original `Host` header and set `X-Forwarded-For`. Allow request bodies as large as `MAX_UPLOAD_MB` and `MAX_IMPORT_MB`, or the limits in **Admin settings** if they are higher there, and allow WebSocket connections on `/collab`: live editing uses them, and nothing can be edited without them. In nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  client_max_body_size 2000m;
}
```

With the proxy on the same machine, also set `PORT=127.0.0.1:3000` in `.env`. Otherwise others can go around the proxy to NotedEh itself, without encryption and with a made-up address in `X-Forwarded-For`.

**Use `https://` as soon as anyone reaches NotedEh from another device.** Over plain `http://`, everyone on the same network can read along, passwords included. Encrypting Personal also depends on it: browsers offer encryption only on `https://` addresses and on `http://localhost`. The certificate has to be one that everyone's devices trust.

## NPMplus

Use version 2026-07-23-r1 or newer. In older ones since the end of 2025, anyone who can reach NPMplus can read its keys and passwords ([CVE-2026-102738](https://cve.report/CVE-2026-102738)).

1. In `.env`, set the address people will use, and let only the proxy reach NotedEh:

   ```sh
   PUBLIC_URL=https://notes.example.com
   TRUSTED_PROXIES=1
   PORT=127.0.0.1:3080
   ```

   That `PORT` is for NPMplus on the same machine with `network_mode: host`, as in its own `compose.yaml`. With NPMplus on another machine, use `PORT=3080` and let the firewall accept that port only from the proxy. Then run `docker compose up -d`.
2. In NPMplus, add a proxy host: your domain name, scheme `http`, forward to `127.0.0.1` (or the address of the NotedEh machine), port `3080`.
3. Under TLS, request a certificate, force HTTPS and turn on HSTS, so that browsers never try the address without encryption. For a name that only exists inside your network, use a DNS challenge.
4. WebSockets need no setting, they are always on in NPMplus. If you set `X-Frame-Options`, choose `SAMEORIGIN` or what upstream sends: `DENY` stops PDF files from showing on pages. With CrowdSec AppSec on, uploads over 10 MB are blocked, so turn that off for this host or raise its limit.
5. Open the `https://` address and sign in. If pages open but cannot be edited, `PUBLIC_URL` is not exactly the address in the browser. **Admin settings** shows both.

If another proxy stands in front of NPMplus, such as Cloudflare, that proxy can read everything except an encrypted Personal.
