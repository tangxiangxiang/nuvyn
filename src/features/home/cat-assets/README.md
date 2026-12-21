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
Petting uses the closed-eye stretch, and feeding uses a gentle nod of the
plain crouch pose rather than the cat with yarn in its mouth. Faces and tails
are not rigged separately. The fish and wand remain independent line-art props.
No art-processing library runs in the browser.
