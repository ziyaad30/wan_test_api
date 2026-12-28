# WAN Test API (Netlify)

A Netlify serverless wrapper around the existing AIArtGen WAN provider calls in `wan_api.py`.
The original Python client remains in the repository; the Netlify API is implemented as a Node.js function.

## Deploy

1. Import this GitHub repository into Netlify.
2. Use the repository root as the base directory. Netlify reads `netlify.toml` and deploys `netlify/functions/api.mjs`.
3. In **Site configuration → Environment variables**, add:
   - Name: `API_ACCESS_TOKEN`
   - Value: your private API token (generate your own; do not commit it to Git).
4. Trigger a deploy/redeploy after adding the variable.

The function intentionally does not contain a default token. Requests return HTTP 503 until `API_ACCESS_TOKEN` is configured.

## Authentication

Every API request must include:

```http
Authorization: Bearer YOUR_API_ACCESS_TOKEN
Content-Type: application/json
```

The custom API token is separate from the upstream AIArtGen bearer token. If the provider requires a bearer token, pass it as `token` in the JSON body or preserve it in the returned `state`.

## Endpoints

Base URL: `https://YOUR-SITE.netlify.app/api`

### Health

`GET /api/health`

### Generate video

`POST /api/generate`

Text-to-video example:

```json
{
  "prompt": "A cinematic aerial shot over a misty mountain forest at sunrise.",
  "ratio": "16:9",
  "duration": 5
}
```

Image-to-video example:

```json
{
  "prompt": "The person slowly turns toward the camera.",
  "image": "https://example.com/input.jpg",
  "ratio": "16:9",
  "duration": 5
}
```

`image` also accepts a base64 string or a base64 data URL. Remote image downloads are limited to 15 MB and redirects are not followed.

Optional generation fields: `state`, `token` (upstream provider token), `negative_prompt`, `seed`, `width`, and `height`. When width and height are supplied, their closest supported ratio is selected.

A successful submission returns `task_id`, `state`, and the raw provider response. The provider handles its own queue; this API does not impose a generation/polling timeout.

### Check task status

`POST /api/status`

```json
{
  "task_id": "TASK_ID_FROM_GENERATE",
  "state": "STATE_FROM_GENERATE"
}
```

The API returns the provider task object, updated `state`, and raw response. Keep passing the latest returned `state` on subsequent calls.

### Upload image separately (optional)

`POST /api/upload`

```json
{
  "image": "https://example.com/input.jpg"
}
```

Returns `image_url` and `state`.

## Python example

```python
import os
import requests

BASE_URL = "https://YOUR-SITE.netlify.app/api"
HEADERS = {
    "Authorization": f"Bearer {os.environ['WAN_API_ACCESS_TOKEN']}",
    "Content-Type": "application/json",
}

created = requests.post(
    f"{BASE_URL}/generate",
    headers=HEADERS,
    json={
        "prompt": "A cinematic aerial shot over a misty mountain forest.",
        "ratio": "16:9",
        "duration": 5,
    },
)
created.raise_for_status()
result = created.json()

status = requests.post(
    f"{BASE_URL}/status",
    headers=HEADERS,
    json={"task_id": result["task_id"], "state": result["state"]},
)
status.raise_for_status()
print(status.json())
```

Set `WAN_API_ACCESS_TOKEN` in the local environment to the same value configured as Netlify's `API_ACCESS_TOKEN`.

## Security notes

- Never commit the personal API token, provider bearer token, or a real `.env` file.
- The custom token is checked on every API route (including health).
- Provider state is base64-encoded for compatibility with the existing client; base64 is not encryption. Treat returned state as sensitive because it can contain the upstream provider token.
- Rotate the Netlify environment variable and redeploy if the custom API token is exposed.
