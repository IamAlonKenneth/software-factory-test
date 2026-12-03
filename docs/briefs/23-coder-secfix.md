# TASK — CODER: security repair (H1, H2, M1, M2)

Source: `~/software-factory/vault/Security-Audits/PHASE-3-SECURITY.md`. These are live findings in the
proxy you just wrote. Fix all four; each needs a failing test that passes after.

## H1 (HIGH) — proxied SVG is script-executable as a document
`GET /api/v1/preview/image?u=…evil.svg` returns `200 image/svg+xml` and a victim who opens that URL
top-level runs the SVG's `<script>` **at our origin**, with credentials — enough to drive admin
actions through the API.

**Fix (both the proxy and `/media`):**
- send `Content-Security-Policy: sandbox; default-src 'none'` on every proxied image and every
  `/media` asset (inert for `<img>` consumers, neutralises a document view)
- for `image/svg+xml` add `Content-Disposition: attachment; filename="image.svg"`
- keep `X-Content-Type-Options: nosniff` and the CORP header as they are

**Proof required:** with a hostile SVG served by your harness, navigate to the proxy URL as a
document in the browser and show `document.title` / any `data-pwn` attribute are **not** set, and that
the page is sandboxed. Paste the header dump too.

## H2 (HIGH) — DNS rebinding / TOCTOU
The guard resolves the hostname and throws the result away; `fetch()` resolves again, so a 0-TTL
attacker domain can pass validation and then connect to loopback.

**Fix:** resolve once and pin. Pass a custom undici `Agent` whose `connect.lookup` returns only the
validated address (and re-validate each redirect hop with the same pinned mechanism). Do not connect
to a hostname you did not validate.

**Proof required:** unit test that the fetch layer receives an **IP**, not a hostname; harness test
where the second resolution would differ — assert the private response is refused and no bytes leak.

## M1 (MEDIUM) — proxy has no limits
Add: per-IP rate limit on the proxy (e.g. 60/min), an in-flight concurrency cap (e.g. 8, return
`503 service_unavailable` without a DB write when saturated), a bounded URL→hash memo (LRU, max
entries, TTL) and a cap on cache writes per minute. Make the limits configurable via env with sane
defaults; document them in `.env.example`.

**Test:** the limiter trips at the configured count; the memo does not grow past its cap; a saturated
proxy returns `503`, not a hang.

## M2 (MEDIUM) — login throttle keys on the proxy's IP, so one attacker locks out the admin
Behind Caddy every request arrives from the proxy address. Add `TRUST_PROXY` (default false): when
true, take the client address from `X-Forwarded-For`'s right-most untrusted hop; when false, use the
socket peer. Keep the per-IP bucket, and add a **global** ceiling that is high enough not to lock a
single operator out (e.g. 50 failures/15 min globally) while the per-IP bucket stays at 5.

**Test:** with `TRUST_PROXY=true` two spoofed XFF values get independent buckets and the global
ceiling still trips; with `TRUST_PROXY=false` a spoofed header is ignored.

## Constraints
Do not push. Do not change endpoint paths or the error envelope. `pnpm test`, `pnpm build`,
`pnpm audit --prod` stay green. Note in `docs/DEPLOY.md` that `TRUST_PROXY=true` is required behind
Caddy.

## Definition of done
Paste: the four header dumps / test results, the SVG-navigation proof, the rebinding proof, and the
gate tails. Reply with files touched and the new test count.
