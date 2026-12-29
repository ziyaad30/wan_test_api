# Project Notes

## Current project

Repository: https://github.com/ziyaad30/wan_test_api

This repository is now a Nano Banana V1 Netlify API. The old WAN provider API is no longer used.

## Upstream implementation

Primary source:
https://github.com/AyGemuy/api-wudysoft/blob/master/src/pages/api/ai/nano-banana/v1.js

Related upstream imports:
- Node.js built-in `fetch`, `FormData`, `Blob`, and `crypto` (no third-party runtime dependencies).
- Node `crypto`
- `src/lib/encoder.js`
- `src/lib/spoof-head.js`

The request endpoints used by the upstream class are:
- `GET https://nanobananaai.org/api/auth/csrf`
- `POST https://nanobananaai.org/api/gen-text-to-image`
- `POST https://nanobananaai.org/api/gen-ghibli-image-4o`
- Status is checked with GET against the matching generation endpoint using `taskId` and `fingerprintId`.

## Netlify implementation

- `netlify/functions/api.mjs`: bearer authentication and API routing.
- `netlify/functions/nano-banana.mjs`: NanoBananaAI request class, implemented with Node.js built-in web APIs so Netlify does not need to bundle external HTTP/form-data packages.
- `netlify/functions/lib/spoof-head.mjs`: upstream-style spoof headers.
- `netlify/functions/lib/encoder.mjs`: stateless encrypted task-state encoder.

The upstream encoder uses a database-backed UUID-to-ciphertext map. That dependency was intentionally replaced because Netlify functions are stateless and status checks may run in a different invocation/instance. The replacement encrypts the complete task/session state with AES-256-GCM and returns it as the opaque `task_id`. Do not revert to the upstream map unless persistent shared storage is added.

## Environment variables

Required:
- `API_ACCESS_TOKEN`: private bearer token for this Netlify API.

Recommended:
- `NANO_BANANA_STATE_SECRET`: stable long random secret used to encrypt task state. If not set, `API_ACCESS_TOKEN` is used. Keep this value unchanged while tasks are being polled.

Never commit actual secrets.

## API routes

Base: `/api/nano-banana`

- `POST /txt2img` with `prompt`, optional `aspectRatio`, `imageCount`.
- `POST /img2img` with `prompt`, `imageUrl`, optional `type`, `aspectRatio`, `imageCount`.
- `POST /status` with `task_id` returned by either generation route. The optional `token` field is accepted; the encrypted task state's original CSRF token remains the default so its cookie/session pair stays consistent.
- `GET /api/health` health check.

All routes except OPTIONS require `Authorization: Bearer <API_ACCESS_TOKEN>`.

## Behaviour and implementation details

- A fresh fingerprint ID is generated for each NanoBananaAI instance/generation.
- CSRF token, cookie pairs, fingerprint ID, and spoofed IP headers are retained in the encrypted task state so status polling reuses the same session identity.
- CSRF response cookies are converted into a valid request `Cookie` header by retaining only each cookie's first `name=value` pair. Never forward `Path`, `HttpOnly`, `SameSite`, `Expires`, or other `Set-Cookie` attributes in the request header. This is a deliberate HTTP-correctness fix to the upstream's raw `join()` behaviour.
- Generation extracts the upstream task ID from `data.data.taskId` (the upstream v1.js format), with top-level and snake_case fallbacks. It rejects responses without a non-empty task ID and reports only response key names plus the provider message; it never encrypts an empty task ID.
- Image URLs are downloaded by the Netlify function and uploaded to the upstream image-to-image endpoint as multipart form data.
- Node.js 20 or later is required. The function uses built-in `fetch`, `FormData`, and `Blob`; do not re-add axios or form-data unless a dependency lockfile and Netlify install are verified.

## Existing project conventions

- Netlify functions directory: `netlify/functions`.
- `netlify.toml` routes `/api/*` to the single `api` function.
- Project uses ES modules (`"type": "module"`).
- Run `npm run check` to syntax-check all function modules.

## Future work

- Test health, txt2img, img2img, and status against the deployed Netlify site.
- If upstream authentication starts returning `no auth: please login`, inspect CSRF Set-Cookie names/values and the outgoing Cookie header without logging raw cookie values or CSRF tokens.
- Preserve this file when changing the API so future sessions can continue from the actual repository state.
