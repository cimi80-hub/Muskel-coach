# Meal scan review prototype (not released)

This branch is a fresh, standalone test UI inspired by the documented Chopstats review workflow. It does not import the source of Chopstats, make diary writes, add a paid provider, change barcode scanning, or deploy a worker. The existing authenticated test worker proposes visible items and estimated grams; the existing database supplies nutrients. Only exact BLS entries and deliberately enumerated aliases auto-match. Ambiguous preparation or variety requires an explicit selection. An unmatched row counts as open, not as zero.

## Quality check, December 11, 2026

Three overhead RGB test images from [Google Nutrition5k](https://github.com/google-research-datasets/Nutrition5k/blob/main/README.md) were submitted to the existing test worker with the same JPEG size cap and routing inputs as the beta. No personal image, browser session, or credential is part of the branch. All three authenticated requests returned items. This checks access and actual model output, not accuracy or iPhone Safari compatibility.

| Dish ID | Weighed reference | Existing model | Material error |
| --- | ---: | ---: | --- |
| dish_1557862738 | Steak, 118 g; 319.8 kcal | 150 g; 375 kcal | Generic grilled/fried meat label; weight +32 g |
| dish_1564427455 | Chicken, olives and tomatoes, 218 g; 354.3 kcal | 280 g; 395 kcal | Added Feta, which is not listed in the reference; chicken preparation was vague |
| dish_1559842047 | Broccoli, pears and mandarins, 285 g; 153.7 kcal | 330 g; 152 kcal | Pears classified as apple; 32 g of broccoli estimated as 100 g |

Calories in the third image agreed by about 2 kcal despite the major component and mass errors. This is why total-calorie agreement alone is not a useful release gate. In the second image the standard BLS grilled breast substitution also differs substantially from the dataset's prepared chicken; choosing a preparation and knowing the measured weight does not account for unobserved oil or a different cut.

## Run and release gate

Run `node tools/foodscan/meal-review-test.cjs` for current BLS aliases, unit separation, missing figures, subtotal recalculation, opt-in code remembering, iOS fallback simulated in the DOM, and basic failure handling. The page also supports a separate gallery and camera, and correcting items without another model call.

Before publishing: compare enough held-out single and mixed plates from relevant cuisines, including sauce/added fat and nonfood images. Log item misses, extras, gram errors and calorie errors separately, before and after review. Compare the same images with a revised object-and-portion prompt, and verify an authentic camera and gallery flow on physical iPhone Safari. No public release based on these three exploratory cases.
