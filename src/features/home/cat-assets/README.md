# Home cat art

The owner supplied the Gemini-generated transparent PNG
`Gemini_Generated_Image_539d5744b935b40e.png` (2048×2048,
SHA-256 `63e637f3bea49806c4678905af5344cb509af7598dec1f3442f337efbeb12170`).
The original is not served. `scripts/home-cat-sprites.py` extracts the sixteen
poses into aligned 2× WebP frames and extracts the separate yarn ball from
the tap pose. `frames.json` stores atlas coordinates and the center of any
baked-in yarn so the independent ball can be handed off without duplication.

Walk and run alternate their original poses with short, offline lower-leg
recovery variants; the supplied sheet is not a continuous animation.
The 96×48 CSS pixel slots include transparent margins. Local CSS layers reuse
the same slot for the idle tail, alternating hind paws and closed-eye nuzzle.
The fish and wand are independent line-art props anchored to the crouching
muzzle and extended paw. The independent ball is 13px across including padding
to match the 10–12px visible yarn in the baked poses. Sleep and computing
include yarn in the original art and are used only when the ball is nearby.

Rebuild with `python scripts/home-cat-sprites.py SOURCE.png OUTPUT_DIR` using
the exact original above and Pillow, NumPy and SciPy. A clipboard copy or
re-encoded PNG may look identical but fail the source hash check. Keep that
check intact. The atlas and manifest are sufficient for playback. No
art-processing library runs in the browser.
