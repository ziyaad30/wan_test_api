# aiartgen.py
import base64
import json
import random
import time
import uuid
from dataclasses import dataclass, field
from typing import Optional

import requests

# ---- constants ----
APP_VERSION_CODE = "831"
APP_VERSION_NAME = "8.3.1"
PLATFORM = "android"

HOSTS = {
    "config": "https://config.production.aiartgen.net",
    "account": "https://account.production.aiartgen.net",
    "sync": "https://sync-task.production.aiartgen.net",
    "async": "https://async-task.production.aiartgen.net",
    "upload": "https://upload.production.aiartgen.net",
}

RATIO_TO_SIZE = {
    "1:1":  (1024, 1024),
    "9:16": ( 720, 1280),
    "16:9": (1280,  720),
    "3:4":  ( 768, 1024),
    "4:3":  (1024,  768),
    "2:3":  ( 832, 1248),
    "3:2":  (1248,  832),
}

# WAN work types only — no _720p variants
WAN_TEXT2VIDEO = "text2video_wan"
WAN_IMAGE2VIDEO = "image2video_wan"
ALLOWED_WAN_WORK_TYPES = {WAN_TEXT2VIDEO, WAN_IMAGE2VIDEO}


def size_from_ratio(ratio: str) -> tuple[int, int]:
    if ratio not in RATIO_TO_SIZE:
        raise ValueError(f"Unsupported ratio {ratio!r}. Allowed: {list(RATIO_TO_SIZE)}")
    return RATIO_TO_SIZE[ratio]


def ratio_from_size(w: int, h: int) -> str:
    """Pick the closest known ratio for the given width/height."""
    target = w / h
    best, best_err = None, float("inf")
    for r, (rw, rh) in RATIO_TO_SIZE.items():
        err = abs((rw / rh) - target)
        if err < best_err:
            best, best_err = r, err
    return best


@dataclass
class AIArtGenClient:
    app_version_code: str = APP_VERSION_CODE
    app_version_name: str = APP_VERSION_NAME
    platform: str = PLATFORM
    device_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    ad_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    android_id: str = field(default_factory=lambda: uuid.uuid4().hex[:16])
    bearer_token: Optional[str] = None
    task_id: Optional[str] = None

    # ---- state helpers ----
    @staticmethod
    def _from_b64(s: str) -> dict:
        return json.loads(base64.b64decode(s).decode())

    @staticmethod
    def _to_b64(obj: dict) -> str:
        return base64.b64encode(json.dumps(obj).encode()).decode()

    def _apply_state(self, state: Optional[str]) -> None:
        if not state:
            return
        try:
            data = self._from_b64(state)
            self.device_id = data.get("device_id", self.device_id)
            self.ad_id = data.get("ad_id", self.ad_id)
            self.android_id = data.get("android_id", self.android_id)
            self.task_id = data.get("task_id", self.task_id)
            if data.get("token"):
                self.bearer_token = data["token"]
            print("[state] Applied:", data)
        except Exception as e:
            print("[state] Failed to apply:", e)

    def _build_state(self, token: Optional[str] = None) -> str:
        return self._to_b64({
            "device_id": self.device_id,
            "ad_id": self.ad_id,
            "android_id": self.android_id,
            "task_id": self.task_id,
            "token": token or self.bearer_token,
        })

    def _build_query(self, extra: Optional[dict] = None) -> str:
        params = {
            "app_version_code": self.app_version_code,
            "app_version_name": self.app_version_name,
            "device_id": self.device_id,
            "platform": self.platform,
            "ad_id": self.ad_id,
            "android_id": self.android_id,
        }
        if extra:
            params.update(extra)
        return "&".join(f"{k}={requests.utils.quote(str(v))}" for k, v in params.items())

    # ---- HTTP ----
    def _request(self, url: str, method: str = "GET", body=None,
                 headers: Optional[dict] = None, token: Optional[str] = None):
        token = token or self.bearer_token
        ua = f"AIArtGen/{self.app_version_name} ({self.platform}; {self.device_id})"
        h = {
            "User-Agent": ua,
            "Accept-Encoding": "gzip",
            "X-Client-Version": self.app_version_name,
        }
        if token:
            h["Authorization"] = f"Bearer {token}"
        if headers:
            h.update(headers)

        print(f"[request] {method} {url}")
        resp = requests.request(method, url, headers=h, json=body, timeout=120)
        print(f"[request] HTTP {resp.status_code}")
        resp.raise_for_status()
        return resp.json()

    # ---- public API ----
    def generate_video_wan(
        self,
        prompt: str,
        *,
        state: Optional[str] = None,
        token: Optional[str] = None,
        image: Optional[str] = None,
        ratio: Optional[str] = None,
        width: Optional[int] = None,
        height: Optional[int] = None,
        duration: int = 5,
        negative_prompt: str = "",
        seed: Optional[int] = None,
    ) -> dict:
        """Create a WAN video task. Only text2video_wan / image2video_wan are used."""
        self._apply_state(state)
        effective_token = token or self.bearer_token

        # resolve dimensions & ratio
        if width and height:
            resolved_ratio = ratio_from_size(width, height)
            resolved_w, resolved_h = width, height
            if ratio and ratio != resolved_ratio:
                print(f"[warn] ratio {ratio!r} disagrees with {width}x{height}; using {resolved_ratio!r}")
        elif ratio:
            resolved_w, resolved_h = size_from_ratio(ratio)
            resolved_ratio = ratio
        else:
            resolved_ratio = "16:9"
            resolved_w, resolved_h = size_from_ratio(resolved_ratio)

        print(f"[generate] ratio={resolved_ratio} size={resolved_w}x{resolved_h} duration={duration}s")

        image_url = None
        if image:
            image_url = self.upload_image(image, token=effective_token)

        work_type = WAN_IMAGE2VIDEO if image_url else WAN_TEXT2VIDEO
        assert work_type in ALLOWED_WAN_WORK_TYPES

        payload = {
            "device_id": self.device_id,
            "prompt": prompt,
            "prompt_translated": prompt,
            "negative_prompt": negative_prompt,
            "model_id": "static",
            "work_type": work_type,
            "width": resolved_w,
            "height": resolved_h,
            "seed": seed or random.randint(0, 10**12),
            "priority": 0,
            "has_face": False,
            "batch_size": 1,
            "steps": 40,
            "cfg_scale": 7,
            "is4k": False,
            "client_diamonds": 0,
            "ratio": resolved_ratio,
            "style": "",
            "video_width": resolved_w,
            "video_height": resolved_h,
            "video_duration": duration,
            "duration": duration,
        }
        if image_url:
            payload["prompt_image"] = image_url

        url = f"{HOSTS['async']}/api/v1/async_task/add?{self._build_query()}"
        resp = self._request(url, "POST", payload, token=effective_token)
        print("[generate] submitted:", resp)

        task_id = resp.get("task_id") or (resp.get("data") or {}).get("task_id")
        if not task_id:
            raise RuntimeError(f"No task_id in response: {resp}")
        self.task_id = task_id

        return {
            "task_id": task_id,
            "state": self._build_state(effective_token),
            "raw": resp,
        }

    def status_video(self, task_id: str, *, state: Optional[str] = None,
                     token: Optional[str] = None) -> dict:
        self._apply_state(state)
        effective_token = token or self.bearer_token
        url = f"{HOSTS['async']}/api/v1/async_task/batch-status?{self._build_query()}"
        resp = self._request(url, "POST", {"task_ids": [task_id]}, token=effective_token)

        tasks = resp if isinstance(resp, list) else (resp.get("tasks") or [])
        task = next((t for t in tasks if t.get("task_id") == task_id), resp)
        return {"task": task, "state": self._build_state(effective_token), "raw": resp}

    def upload_image(self, image_input, *, token: Optional[str] = None) -> str:
        """image_input: URL, data URL, base64 string, or bytes."""
        if isinstance(image_input, (bytes, bytearray)):
            buf, filename, ctype = bytes(image_input), "upload.jpg", "image/jpeg"
        elif image_input.startswith("data:"):
            head, b64 = image_input.split(",", 1)
            mime = head.split(";")[0].split(":")[1]
            ext = mime.split("/")[1]
            buf, filename, ctype = base64.b64decode(b64), f"upload.{ext}", mime
        elif image_input.startswith("http"):
            r = requests.get(image_input, timeout=60)
            r.raise_for_status()
            buf = r.content
            ctype = (r.headers.get("content-type") or "image/jpeg").split(";")[0]
            filename = f"upload.{ctype.split('/')[1]}"
        else:
            buf = base64.b64decode(image_input)
            filename, ctype = "upload.jpg", "image/jpeg"

        files = {"file": (filename, buf, ctype)}
        data = {"mimeType": ctype}
        url = f"{HOSTS['upload']}/api/v1/upload?{self._build_query()}"
        h = {}
        if token or self.bearer_token:
            h["Authorization"] = f"Bearer {token or self.bearer_token}"
        print(f"[upload] POST {url}")
        r = requests.post(url, files=files, data=data, headers=h, timeout=120)
        r.raise_for_status()
        j = r.json()
        path = j.get("file_path") or (j.get("data") or {}).get("file_path") or j.get("url")
        if not path:
            raise RuntimeError(f"Upload failed: {j}")
        print(f"[upload] -> {path}")
        return path


# ============ TEST + AUTO-POLL ============

def poll_until_done(client: AIArtGenClient, task_id: str, state: str,
                    interval: int = 3, max_attempts: int = 200) -> dict:
    """Poll status_video until status is completed/failed or max_attempts reached."""
    last = None
    for i in range(1, max_attempts + 1):
        s = client.status_video(task_id, state=state)
        t = s["task"]
        status = t.get("status")
        progress = t.get("progress")
        print(f"[poll {i:03d}] status={status} progress={progress}")
        last = t
        if status in ("completed", "failed", "error", "canceled", "cancelled"):
            return t
        time.sleep(interval)
    print(f"[poll] gave up after {max_attempts} attempts")
    return last


if __name__ == "__main__":
    client = AIArtGenClient()

    prompt = "a drone shot flying over a misty mountain forest at sunrise"
    ratio = "16:9"
    duration = 5

    print("=" * 60)
    print(f"PROMPT   : {prompt}")
    print(f"RATIO    : {ratio}")
    print(f"DURATION : {duration}s")
    print("=" * 60)

    res = client.generate_video_wan(prompt=prompt, ratio=ratio, duration=duration)
    task_id = res["task_id"]
    state = res["state"]

    print(f"\n>>> task_id = {task_id}")
    print(f">>> state   = {state}\n")

    final = poll_until_done(client, task_id, state, interval=3, max_attempts=1000)

    print("\n" + "=" * 60)
    print("FINAL TASK:")
    print(json.dumps(final, indent=2))
    print("=" * 60)

    # Try to show the video URL if present
    for key in ("video_url", "url", "result_url", "output_url"):
        if final.get(key):
            print(f"\nVIDEO URL: {final[key]}")
            break
    else:
        # sometimes nested
        result = final.get("result") or final.get("output") or {}
        for key in ("video_url", "url", "result_url", "output_url"):
            if isinstance(result, dict) and result.get(key):
                print(f"\nVIDEO URL: {result[key]}")
                break
