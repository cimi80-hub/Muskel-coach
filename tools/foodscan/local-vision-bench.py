"""Run three held-out Nutrition5k fixtures and an original nonfood control.
Example: python tools/foodscan/local-vision-bench.py /tmp/local-fixtures
Start the local app (8780) and llama.cpp (8082) first. Requires Pillow.
Downloads only public reference photos; inference is loopback-only.
"""
import base64
import io
import json
from pathlib import Path
import sys
import time
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageOps

IDS = ("dish_1557862738", "dish_1564427455", "dish_1559842047")
BASE = "https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset/imagery/realsense_overhead"
API = "http://127.0.0.1:8780/api/meal-vision"

def fixture(dish, target):
    output = target / (dish + ".jpg")
    if output.exists():
        return output
    if dish == "no-food":
        image = Image.new("RGB", (480, 400), (32, 34, 40))
        pen = ImageDraw.Draw(image)
        pen.text((30, 25), "Mahlzeitenscanner - Beta", fill="white")
        pen.rounded_rectangle((20, 90, 440, 185), 18, fill=(60, 64, 70))
        pen.text((35, 115), "Datei auswaehlen", fill="white")
        pen.text((35, 240), "Keine Lebensmittel erkannt.", fill="white")
    else:
        with urllib.request.urlopen(f"{BASE}/{dish}/rgb.png", timeout=20) as response:
            image = ImageOps.exif_transpose(Image.open(io.BytesIO(response.read(5_000_000)))).convert("RGB")
        image.thumbnail((512, 512))
    image.save(output, quality=82)
    return output

def main(target):
    target.mkdir(exist_ok=True, parents=True)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for dish in (*IDS, "no-food"):
        photo = fixture(dish, target)
        data = json.dumps({"image":base64.b64encode(photo.read_bytes()).decode()}).encode()
        request = urllib.request.Request(API, data=data, headers={"Content-Type":"application/json"})
        start = time.monotonic()
        try:
            with opener.open(request, timeout=110) as response:
                result = json.load(response)
        except urllib.error.HTTPError as error:
            result = json.load(error)
        result["seconds"] = round(time.monotonic() - start, 2)
        (target / (dish + ".local.json")).write_text(json.dumps(result, ensure_ascii=False) + "\n")
        print(dish, json.dumps(result, ensure_ascii=False), flush=True)

if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Pass a directory for the four public/local benchmark fixtures.")
    main(Path(sys.argv[1]))
