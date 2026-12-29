# Nano Banana API (Netlify)

Netlify serverless API wrapper for the Nano Banana V1 endpoints at `nanobananaai.org`.

## Deploy

1. Deploy this repository to Netlify using the repository root.
2. Set these environment variables in Netlify:

   - `API_ACCESS_TOKEN`: private bearer token required by this wrapper.
   - `NANO_BANANA_STATE_SECRET`: a long random secret used to encrypt task state. Keep it stable between deployments. If omitted, `API_ACCESS_TOKEN` is used.

3. Redeploy after setting the variables.

Do not commit real secrets to Git.

## Authentication

All API calls require:

```http
Authorization: Bearer YOUR_API_ACCESS_TOKEN
Content-Type: application/json
```

## Endpoints

Base URL: `https://YOUR-SITE.netlify.app/api/nano-banana`

### Health

`GET /api/health`

### Text-to-image

`POST /api/nano-banana/txt2img`

```json
{
  "prompt": "A cinematic photograph of a small cabin beside a lake at sunrise.",
  "aspectRatio": "1:1",
  "imageCount": 1
}
```

### Image-to-image

`POST /api/nano-banana/img2img`

```json
{
  "prompt": "Turn this illustration into a realistic photograph.",
  "imageUrl": "https://example.com/image.jpg",
  "type": "Anime to Real",
  "aspectRatio": "2:3",
  "imageCount": 1
}
```

### Status

`POST /api/nano-banana/status`

```json
{
  "task_id": "TASK_ID_RETURNED_BY_GENERATION"
}
```

The returned `task_id` is an encrypted, self-contained state token. Pass it back unchanged when checking status. It contains the upstream task ID, CSRF token, fingerprint ID, and session cookies.

All three actions return JSON. Generation returns `task_id`; status returns the upstream status response.

## Python example

```python
import requests

BASE_URL = "https://YOUR-SITE.netlify.app/api/nano-banana"
HEADERS = {
    "Authorization": "Bearer YOUR_API_ACCESS_TOKEN",
    "Content-Type": "application/json",
}

created = requests.post(
    f"{BASE_URL}/txt2img",
    headers=HEADERS,
    json={
        "prompt": "A cinematic photograph of a small cabin beside a lake at sunrise.",
        "aspectRatio": "1:1",
        "imageCount": 1,
    },
)
created.raise_for_status()
task_id = created.json()["task_id"]

status = requests.post(
    f"{BASE_URL}/status",
    headers=HEADERS,
    json={"task_id": task_id},
)
status.raise_for_status()
print(status.json())
```

## Notes

- Each generation creates a fresh fingerprint ID.
- CSRF cookies are retained in the encrypted task token for status requests.
- The encoder is stateless and uses AES-256-GCM, rather than the original repository's database-backed UUID map. This is necessary because separate Netlify function invocations cannot rely on an in-memory or local database map.
- The original upstream response is checked for a real task ID. An application-level authentication error is returned as an error instead of being treated as a successful generation.
