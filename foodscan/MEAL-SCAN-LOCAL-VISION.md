# Local vision alternative (engineering trial; not a release)

This is a working local image-to-food pipeline using the open-source [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md) (MIT) and [Qwen3-VL Instruct GGUF](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF) (Apache 2.0 weights). Its separation of vision, portions, and database matching follows the architecture described by [Nutrition Tracker](https://github.com/Archaryy/nutrition-tracker), but no files were copied from that project. No model weights or third-party datasets are included in this branch.

This route is available only on loopback and never forwards photos or credentials to a cloud endpoint. It recognizes visible item names and estimates grams; it returns unknown amounts explicitly and never asks the model for calories. Existing BLS matching and manual correction take over in the browser. The public Cloudflare route, diet diary, and barcode scanner are unchanged. This is a desktop engineering preview, **not** an offline iPhone/Safari build.

## Run locally

Use Node 22+ and a recent llama.cpp CPU release (tested with b13171). Download matched LLM and vision projection GGUFs from Qwen. The 2B Q4_K_M/Q8_0 pair is about 1.55 GB; the 4B pair roughly 3 GB. No paid inference API or user test code is needed.

In a local shell at the repository root, with the two GGUF path placeholders replaced:

```sh
export MEAL_LOCAL_TOKEN="$(openssl rand -hex 32)"
llama-server -m /path/to/LLM.gguf --mmproj /path/to/mmproj.gguf \
  --host 127.0.0.1 --port 8082 -c 4096 -np 1 --alias meal-vision-local \
  --api-key "$MEAL_LOCAL_TOKEN" &
node tools/foodscan/local-vision-server.cjs
```

Open `http://127.0.0.1:8780/` on that computer. Keep both services bound to localhost; this development service is not intended for public hosting. Never reuse that temporary API key elsewhere.

## Checks

```sh
node tools/foodscan/local-vision-test.cjs
node tools/foodscan/meal-review-test.cjs
python tools/foodscan/local-vision-bench.py /tmp/local-fixtures
```

The Python comparison needs Pillow and public [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k/blob/main/README.md) photos on the first run; the recognition requests are entirely local. Test results are exploratory; three cafeteria plates cannot establish accuracy. Use the same input pixels with competing models, compare which ingredients appeared, compare known weights for correctly matched ingredients, count extras and omissions, and do not equate calorie agreement with detection accuracy.
