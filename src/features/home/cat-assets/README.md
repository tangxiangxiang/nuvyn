# Home cat art

The owner supplied the Gemini-generated transparent PNG
`Gemini_Generated_Image_539d5744b935b40e.png` (2048×2048,
SHA-256 `63e637f3bea49806c4678905af5344cb509af7598dec1f3442f337efbeb12170`).
The original is not served. `scripts/home-cat-sprites.py` extracts the thirteen
poses into aligned 2× WebP frames and extracts the separate yarn ball from
the tap pose. `frames.json` stores atlas coordinates and the center of any
baked-in yarn so the independent ball can be handed off without duplication.

The owner's transparent five-column sheet (2304×1728) supplies yawn, groom
and belly-up poses. After building the base atlas, run
`python scripts/home-cat-daily-sprites.py SHEET.png [OUTPUT_DIR]`
to append those poses. The combined atlas is 768×480 pixels.

Feeding uses the owner's two 4914×768 JPEG sequences. Run
`node scripts/home-cat-feed-strip.mjs FOOD.jpg FISH.jpg [OUTPUT_DIR]`
with the project's Playwright Chromium installed. The 13 slots in `feed.png`
share the same ground and mouth anchors. On press, the selected dish is
held up to 22px above its serving position; the cat faces it, including at
either lane edge. Release drops the dish vertically with an abortable
native animation, then the cat approaches the mouth anchor x=67 in the
96px slot (mirrored for leftward travel). The dish stays still through the
last head lift and fades out while the cat rests. Reduced motion settles
directly on release. Cancelling a hold removes the raised dish immediately.

Walking uses the owner's PixelForge export `小猫_pixel_frames.zip`
(SHA-256 `e52042604106e4f213a3aa1278486dd652fbe4fcc378e0c26374b7c9fcbabbcd`).
To rebuild `walk.png`, pack the 24 transparent 106×96 PNGs in `05_行走`
in manifest order, left to right without padding or resizing (2544×96).
Frames 1–8 start the walk with a blink. Frames 9–24 loop at four frames
per stride period in the original strip. `python scripts/home-cat-motion-sprites.py`
packs the original and motion-warped midpoint frames into `walk-smooth.webp`
(5088×96, 48 frames, eight per stride). The original 24 frames remain exact;
the first 16 play once, followed by the remaining 32 on repeat. The 2× strip is
offset by 22px horizontally and 5px vertically in the existing slot so the eyes
and paws align with idle. Walking distance and stride duration do not change.

Turning uses the existing idle frame at both ends of a five-frame strip;
three generated standing three-quarter/front poses fill the midpoint. The
transparent source sheet has SHA-256
`1bb6a4d2982cc315116cca6e78d2959df2b2ae674b85d007fa7d27d8b74d1abf`.
Run `python scripts/home-cat-motion-sprites.py TURN_SHEET.png [ASSET_DIR]` to
pack `turn.webp` (960×96). The five frames share the same ground
anchor; only the starting facing mirrors the strip. The logical facing still
changes halfway through the original turn duration.

Running uses the owner's upright-tail 16-frame transparent strip (5632×704).
Rebuild `run.png` with
`python scripts/home-cat-run-strip.py SOURCE.png [OUTPUT.png]`. The script
checks the source SHA-256, uses one scale and ground line for the entire
stride, and starts and ends on contact frames to match the idle pose.
The animation loops once per stride and travel uses the same cadence.
The served `run-smooth.webp` and `sprint-smooth.webp` interleave their
16 original key poses with 16 motion-compensated midpoint poses (32 frames
per cycle); cadence and travel speed are unchanged. The browser samples the
strip at the display refresh rate, so high-refresh displays benefit most.
Fast running uses a compact 16-frame revision of the owner's original sprint
sheet, referencing the existing idle and normal-run character. The generated
2048×768 transparent 4×4 source `compact-sprint-source.png` has SHA-256
`276bf76fb445f4ce22a47dbc37e07c4699ea1d2148c122765ad3b044f9540b1a`.
The same run-strip script packs it into `sprint.webp` at a uniform .52× scale,
using measured eye-center anchors and a common ground line per source row.
Its eye center is registered at 117 physical pixels (the normal run anchor,
near idle at 115), reducing head displacement at the start and end of a sprint
without changing its source art, scale, stride period, or foot heights.
The shorter torso and compact leg reach match the idle kitten more closely;
the head and eyes stay comparable in size across the extended/gathered phases.
The original 2048×256 sprint sheet remains reproducible by its existing hash.
Moves of at least 130px that already request running use the faster stride;
ordinary short runs and chases retain the original run. A sprint targets
84px per stride and 300px/s, normally within a 270–290ms cadence. Bound the
whole-stride count by the 280px/s minimum at 270ms. When no whole stride count
fits 280–350px/s within the normal cadence (for example, 130px or 210px),
relax only the upper period bound to cap travel at 350px/s. At 130px this is
one complete 371.43ms stride, rather than two 270ms strides at 241px/s.
Never reduce the 270ms floor: the 16 frames have at least one 60Hz refresh
per frame in theory. Both gaits finish complete strides on contact frames.
The fallback walk and run alternate the original poses with short,
offline lower-leg recovery variants while the strips load.
The 96×48 CSS pixel slots include transparent margins. Local CSS layers reuse
the same slot for the idle tail, alternating hind paws and closed-eye nuzzle.
The independent ball is 13px across including padding
to match the 10–12px visible yarn in the baked poses. The sleeping pose includes
yarn in the original art and is used only when the ball is nearby.

Click the cat or use Pet for one grounded affectionate response. The
existing resting atlas uses frames 26–33 of its standing row for a slow
blink, holds frame 30 briefly, and adds a slight lean about the planted
paws. No vertical take-off, shadow change, surprise symbol, or extra
asset request. The original closed-eye nuzzle remains the static/reduced
motion fallback. A seated kitten keeps the same seated row when petted;
a napping or yarn-sleeping kitten keeps the independent nap posture,
releasing the baked yarn exactly once. Rest resumes in the same pose
without an intermediate standing frame. Long press still lifts the cat.

Historical jump artwork (retained for source history, no longer used by Pet):
crouched anticipation, hind-paw push-off, horizontal four-foot hop, forepaw
descent and soft landing. The six intermediate poses were redrawn from the
approved idle and run art, retaining the original neutral face, black coat,
head proportions and four-foot anatomy, with the same small pupil catchlights
as idle. The 1774×887 source
`natural-jump-glossy-source.png` has SHA-256
`f66cb5e8ca775abcc8c705786dab5c9b5e737177261f1c64c849b974cdd35bd9`.
Rebuild `reaction.webp` (1536×96) with
`python scripts/home-cat-motion-sprites.py --reaction SHEET.png [ASSET_DIR]`.
The poses share one .29 scale and the original idle eye-center X. Planted paws
share the idle ground line; the arc rises up to 13 CSS px at the apex and
descends through a distinct forepaw-reaching pose. The one-shot 630ms strip
starts and ends on exact idle atlas pixels and stays inside the 96×48 slot.
`reaction-smooth.webp` adds 7 registered midpoints (15 total frames),
keeping the 630ms duration, original silhouette anchors and exact idle endpoints.
Rebuild all three smooth strips using
`python scripts/home-cat-motion-sprites.py --smooth [ASSET_DIR]`.
Both jump strips and the historical surprise SVG are retained without
being mounted or downloaded by Home. Running and sprinting remain free
of dust and speed lines, and catching yarn displays no stars. The contact
shadow stays at its shared ground line.

Click the independent yarn ball to start yarn play. Holding the ball for 350 ms enables two-dimensional dragging
inside the lane: it can be moved horizontally within the reachable paw range or
lifted as high as the top of the 48px stage. Its floor shadow follows only X,
while the ball and its hit target follow both axes. Release keeps the horizontal
position and lets the lifted ball fall and settle; reduced motion settles immediately.
Escape, pointer cancellation, resize and unmount release the gesture.
Keyboard users can activate both controls, move horizontally using left/right,
and lift or lower the ball using up/down. Keyboard-visible focus suspends
autonomous travel and embedded-yarn actions so focus cannot drift or disappear;
explicit interactions still work, and normal activity resumes after focus leaves.
Mouse presses take pointer ownership as before.
Direct play starts with a chase, then usually rests; it may instead follow
with one tap, roll, or carry. It never repeats three forced chases.
The independent yarn has a small ground shadow that stays on the floor when
lifted. Releases settle using the height at the baked contact anchor, with a
short fall and a small rebound only for raised poses. Rotation follows actual
clamped roll distance. A replacement ball action waits for an interrupted toss
to land; petting and feeding remain immediate. All motion uses the existing
abortable animation ownership.

Rebuild the WebP assets with `python scripts/home-cat-sprites.py SOURCE.png OUTPUT_DIR` using
the exact original above and Pillow, NumPy and SciPy. A clipboard copy or
re-encoded PNG may look identical but fail the source hash check. Keep that
check intact. The atlas and manifest are sufficient for playback. No
art-processing library runs in the browser.

Quiet rest uses a 48-frame, four-row lossless WebP atlas (`rest.webp`,
9216×384). Standing idle retains the exact original key pose, with local
motion of the chest, tail and ear and a brief blink formed from the original
eyes. Seated idle rests both forepaws on the ground. The independent nap
and the existing sleep-with-yarn variant breathe slowly; the baked yarn
anchor remains stationary. The rows play at 3.6s, 4.2s, 4.8s and 4.8s
respectively, without moving the actor track. New seated and nap key poses
are packed into the previously unused atlas cells 17 and 18. Regenerate the
rest loops with `python scripts/home-cat-rest-sprites.py [ASSET_DIR]`; the
optional `--source REST_SHEET.png` packs the exact transparent source sheet
(hash checked in the script). No browser art-processing dependency is added.
The original idle and other existing atlas cells are unchanged. A seated
rest lasts 8–20 seconds. When yarn is too far away to sleep beside, the cat
naps in place instead; the existing 20–70-second rest and cancellable
choreography apply to both variants. Reduced motion continues to show
the static original standing pose, and visibility changes cancel active rest.

A 350ms hold on the kitten takes direct pointer ownership of its own lane.
The new horizontal four-legged `held` pose has relaxed dangling paws and
retains the standing kitten's eye scale. Its 72px visible height leaves
12 CSS pixels above the ears; the lift is limited to 10px in the normal
48px lane. Regenerate the held atlas cell with
`python scripts/home-cat-rest-sprites.py [ASSET_DIR] --held-source HELD.png`
(the exact source hash is checked). The horizontal cat track retains the
floor shadow; a separate vertical layer carries the drawing and hit target.
Release falls under gravity, plants the paws in a short crouch, then resumes
idle. Escape, pointer cancellation, resize, visibility change, and replacement
interactions release ownership. Reduced motion settles immediately. Short
clicks still pet, and keyboard left/right moves the kitten; up lifts and lands.

Locomotion playback is bounded by the exact full-stride count from
`planStride`, rather than an infinite CSS loop. The optional walking opening
and steady loop may use fractional strip iterations corresponding to whole
physical strides. At the planned end the image returns to its first grounded
frame; a delayed JavaScript pose handoff can no longer cause a stationary
actor to keep running. The actual gait speeds, source art, and authored frame
count have not changed. The fallback gait and carried-yarn paw motion use the
same bound.

While the feed button is held, moving the captured pointer drags the suspended
dish horizontally and vertically within the lane. The kitten stays at its
current position and faces the dish. The dish's X range is projected onto
reachable mouth anchors (including narrow lanes); releasing drops from the
actual held height and approaches the final serving point, not the original
preview. During a drag the open menu is visually suppressed while pointer capture
is retained, and closes on release so the bowl remains visible. A click without
movement retains the original placement and open menu. Reduced
motion settles and positions the kitten immediately. Cancelling the gesture
removes the dish without serving.

A mouse pointer dwelling for 180ms in the immediate vicinity of a standing
idle kitten can attract its attention. A center/front glance reuses the
first half of the existing five-frame grounded turn, holds briefly, and
reverses that half-turn on leaving; an opposite-side gaze uses the existing
full turn without moving the actor's track. A cooldown prevents repeated
interruptions. The pointer is observed only in the Home cat lane, not with
a global listener. Touch, reduced motion, direct manipulation, feeding,
yarn play, sleeping, and locomotion are not interrupted by mouse attention.

### Direct play opening

Clicking a nearby ball now chooses from reachable chase, tap, roll/toss,
or carry poses instead of always beginning with a chase. Distant balls
still invite a chase; lanes without enough travel room use a quiet action.
The toss approach uses the existing paw anchor before rolling onto the back
and checks both contact and final pose against the lane. A quiet play action
ends naturally; only a successful chase may receive the existing optional
single follow-up. No new assets or effects are involved.

A belly-up toss releases the single visible ball from the exact baked pivot.
The existing bounce and bounded horizontal track movement run concurrently
under the same owner signal, then the ball makes a short grounded roll.
Rotation is intentionally deferred until landing so it cannot rotate the
vertical transform's axis. Interruption freezes both axes at their actual
in-flight positions; no changes to the sprite atlas are needed.

Motion-only strips are mounted once when a visible kitten first has normal
motion enabled. Reduced-motion startup uses only the original atlas and
meal art; it does not download the resting, gait, or turn strips.
Switching the system preference on starts the existing load/fallback path;
switching back to reduced motion pauses playback without mounting duplicate
images or downloading the same strips again. A decoded finite-action
strip becomes ready only when the current gesture exits its pose group,
so a late request cannot restart a gait or meal halfway through travel.

Feeding now releases its actual pointer capture immediately on cancellation,
including window blur and document visibility changes while the food button
is still mounted. The owner is cleared before releasing capture, so the
resulting lostpointercapture cannot restart or cancel a replacement action.

Carrying yarn reuses the steady eight-frame-per-stride walking strip rather
than moving only the hind-paw detail of the baked carrying pose. The visible
yarn drawing shares the original baked mouth anchor and source toy art; the
independent track stays hidden until release. The existing finite stride
count determines how many frames play, including short carries. If the
walking strip cannot load, the original baked carrying pose is retained.
A stationary carry at the lane edge starts with a zero stride count, never
replaying the previous walk. The actual carrying travel assigns its own
finite stride count before movement begins.

The held bowl's orientation follows its actual side relative to the current
kitten, not a future serving pose. After the bowl lands, the kitten approaches
the selected mouth anchor and, if needed, turns in place before eating. This
preserves the exact dish location even when approaching from the opposite
direction on a near-edge placement.
