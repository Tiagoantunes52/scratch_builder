# 🌴 Scratch Builder

A 3D homestead builder set on a tropical island, made with **Three.js + TypeScript + Vite**.
You wash ashore with a few stones, sticks and some plant fiber, then gather, craft and build your way up to a stilt house in the lagoon.

This is the **base game**. It's built to grow: every feature is a separate module, and all content (items, recipes, resources, buildings, milestones) is plain data.

---

## Running it

Requires **Node.js 22.12 or newer** (`node -v` to check; if your distro's version is older, install a newer one with [nvm](https://github.com/nvm-sh/nvm)).

```bash
npm install
npm run dev        # opens http://localhost:5173
```

Other scripts:

| Command             | What it does                                   |
| ------------------- | ---------------------------------------------- |
| `npm test`          | Unit tests (inventory, crafting, building grid, saves, island generation, waves, physics) |
| `npm run test:shaders` | Runs the game in headless Firefox and fails on any shader or console error (needs `geckodriver`) |
| `npm run typecheck` | TypeScript check                               |
| `npm run build`     | Typecheck + production build into `dist/`      |
| `npm run preview`   | Serve the production build                     |
| `npm run assets`    | Rebuild web-ready art from `assets-src/` (see Asset pipeline) |
| `npm run media`     | Rebuild the sounds and star map (see Sound) |

GitHub runs the types, tests, build and shader check on every pull request (`.github/workflows/checks.yml`).

Useful URL options while developing:

- `?seed=1234`: start a fresh island with a specific seed (the same seed always gives the same island)
- `?continue`: skip the start screen and load the save
- `?seed=1234&perf`: run the rendering benchmark, one 90-second camera orbit (`&perf=20` for 20 seconds). See [Rendering](#rendering).
- `?quality=low` (or `medium`, `high`): override the graphics setting for this visit
- `?weather=storm` (or `rain`, `cloudy`, `clear`): keep one kind of weather

In the browser console, `__game` is the running game and `__tokens` the service tokens, e.g.
`__game.ctx.services.get(__tokens.inventory).give('palm_log', 10)`.

## Controls

| Key            | Action                                  |
| -------------- | --------------------------------------- |
| W A S D        | Move (Shift sprints, Space jumps)       |
| Drag mouse     | Turn the camera; wheel zooms            |
| E / Q          | Main / second action on what you face   |
| F              | Eat or drink the most useful food       |
| I or Tab       | Bag & crafting                          |
| B              | Build menu                              |
| R / X          | Rotate / remove a piece while building  |
| Esc            | Cancel, or open the pause menu (graphics, FPS counter, volume, character, credits) |

## What's in the base game

- **Procedural island** (seeded): beach, a wide shallow lagoon with sandbars, grassland, jungle, and rocky highlands around an old volcanic peak, plus a freshwater spring inland.
- **Day/night cycle** (16 real minutes per day) and **real tides** (two highs and two lows a day). Tide pools with shellfish can only be reached at low tide.
- **Weather**: passing clouds, rain and thunderstorms, with higher waves and stronger wind. Roofs keep the rain out.
- **Rolling ocean waves** that calm down over the shallow lagoon, with whitecaps and shore foam. When you swim, you ride the same waves you see.
- **Physics engine** (Rapier): solid buildings, trees and rocks, slopes too steep to walk up, and steps you can climb.
- **Needs**: hunger and thirst drain slowly. If they run out you lose health, and at zero you collapse and wake up at home the next morning. Nothing is lost.
- **Gathering** with tool tiers: bare hands → stone axe (palms, cabbage trees) → flint axe (hardwood) and flint spear (fishing). Cabbage trees on the grassland and at the jungle edge are a rich source of plant fiber.
- **Crafting**, including recipes that need a burning campfire nearby.
- **Rain puts campfires out**, also while you sleep. Lighting one again takes 2 sticks and 1 plant fiber, and has to wait until it's dry. A fire inside a lean-to keeps burning.
- **Storms wear down thatch.** Roofs and lean-tos get holes, and after weeks without repairs they're blown apart and let the rain in. Palm fronds fix them. Nothing is ever destroyed.
- **Rain catchers** fill up in the rain, so you can live far from the spring.
- **Building**: a campfire and a lean-to placed anywhere, plus grid-snapped **stilt platforms** (they work over shallow water), log walls, doorways, thatch roofs and steps. Pieces snap to each other, and removing a piece refunds half its cost.
- **Milestones** that guide you (the current one is shown top-left), unlock content, and fire an event future puzzles can hook into.
- **An animated character** you can dress up (Menu → Character): two bodies, five hair styles, skin tones, hair colour, and the colours of a T-shirt and shorts. It runs, sprints, jumps and swims; chops with an axe in hand, strikes flint off the rocks with a hammerstone, kneels to craft and to drink, bends to pick things up, and stabs at fish with a spear.
- **Saving**: automatic every minute, when you sleep, and when the tab is hidden. Saves are versioned, with migrations.

---

## Architecture

```
src/
  main.ts               start screen, creates the Game
  config.ts             all tuning numbers (day length, tides, speeds, needs…)
  services.ts           service interfaces + tokens shared by modules
  core/                 engine-level code, no gameplay
    Game.ts             renderer, scene, loop, module lifecycle
    RenderPipeline.ts   draws the frame: HDR scene, then tone mapping
    graphics.ts         quality levels and what each one costs
    Module.ts           GameModule interface + GameContext
    EventBus.ts         typed events  (event list: core/events.ts)
    Services.ts         typed service registry
    SaveManager.ts      versioned saves, per-module slices, migrations
    Input.ts            key bindings, mouse drag/click
  content/              DATA ONLY: items, recipes, nodes, buildables, milestones
  modules/              one folder per feature (time, world, player, needs,
                        inventory, resources, interaction, crafting, building,
                        progression)
  world/                island generation, terrain, water, sky, physics, models
  ui/                   HTML overlay: HUD, panels, toasts
  assets/               asset loading + which asset replaces which model
public/assets/          optimised models, textures, HDR (made by the pipeline)
scripts/build-assets.mjs  asset pipeline
tests/                  Vitest unit tests for the pure logic
```

### Modules

Every feature is a `GameModule` (see `core/Module.ts`) with a simple lifecycle:

1. `init(ctx)`: create objects and `provide` services.
2. `load(data)`: only when continuing, restores this module's save slice.
3. `start(ctx)`: every service exists now, so wire things together.
4. `update(dt)` / `lateUpdate(dt)` every frame.
5. `save()`: returns a JSON slice, stored under the module's `id`.

The module list lives in `src/modules/index.ts`. **Adding a feature = writing a module and adding it to that list.**

### Talking between modules

- **Services** for direct calls: `ctx.services.get(Tokens.inventory).give('stone', 2)`. Modules depend on the *interfaces* in `services.ts`, never on each other's classes.
- **Events** for reactions: `ctx.events.on('progression:milestone', …)`. Emitters don't know who's listening.
- **Interaction providers**: anything can add things the player can interact with (`interaction.addProvider(...)`). Resource nodes and buildings already do. NPCs or puzzle objects would too.

### Content is data

| To add…              | Edit                       | Notes |
| -------------------- | -------------------------- | ----- |
| an item              | `content/items.ts`         | `food` makes it edible, `tool` makes it a tool |
| a recipe             | `content/recipes.ts`       | optional `station` and `requires` (milestone) |
| a resource           | `content/nodes.ts`         | `spawn` rules place it automatically on every island; up to two actions (E/Q); `models` gives it several looks |
| a building piece     | `content/buildables.ts`    | pick a `placement` (`free`, `platform`, `edge`, `roof`, `ramp`) and a `model` |
| a milestone          | `content/milestones.ts`    | `check(stats)` decides when it completes |

The content is validated at startup (`Content.validate()`), so a typo in an item id fails loudly instead of silently.

### Models and art assets

Content refers to models **by name** (`palm`, `hardwood`, …). A name resolves to a real asset when one is bound to it, and to a generated placeholder otherwise. The game still runs if `public/assets/` is missing.

| What | Where |
| ---- | ----- |
| Generated models | `world/models/nature.ts`; building pieces in `world/models/pieces.ts`, from the logs, planks and thatch in `timber.ts` |
| Which asset replaces which model | `src/assets/bindings.ts` |
| Loading (with progress bar) | `src/assets/AssetLibrary.ts`, reads `public/assets/assets.json` |
| Drawing many copies (chunks, LODs, culling) | `world/InstancedLayer.ts` |

Assets in use (see `public/assets/CREDITS.md` for sources and licences):

- **Island Tree 03** and **Tree Small 02** (Poly Haven) are the jungle's hardwood trees, two levels of detail each. Each tree uses one or the other (about 40/60), so the jungle isn't one tree repeated.
- **Coconut palm** ("Flora", glTF) and **Plant Series – Palm Tree** (Sketchfab, a fan palm, with a Poly Haven bark) are the palms, about two coconut palms for every fan palm, two levels of detail each.
- **Cordyline indivisa** (Fab, FBX) is the cabbage tree, with two levels of detail.
- **Anthurium** and **Fern 02** (Poly Haven) are jungle undergrowth, in three and four variants.
- **Coast Rocks 03** (Poly Haven) makes a few rocky patches at the waterline around the island. They're solid (a collider built from the rock's own shape, so you can climb onto them) but not resources.
- **Boulder 01** (Poly Haven) is the flint outcrops in the highlands. **Rock 07** (Poly Haven) is the rocks around the pond, the loose stones, campfire rings, and the rock of the spring and tide pools. Building logs reuse the two jungle trees' bark.
- **Low Poly Tree Scene Free** (Sketchfab) dresses the pond: its grass tufts are the reeds at the water's edge, its two small trees stand around it, and its ground texture makes the muddy banks.
- Terrain photo layers, each adding detail on top of the game's own colours:
  - **Ground092A** (ambientCG) on the beach, and **Aerial Beach 01** (Poly Haven) on the wet sand and lagoon floor.
  - **Leafy Grass** (Poly Haven) on the grassland.
  - **Forest Leaves 03** (Poly Haven) on the jungle floor.
  - The pond scene's mud-and-moss ground on the pond's banks.
  - **Cliff Side** (Poly Haven) on the rocky highlands and steep slopes. It's projected from the sides on cliffs, so the strata stay horizontal.
- **Quarry 02** HDR (Poly Haven) gives image-based daytime lighting, turned to match the game's sun.
- **MakeHuman system assets** (CC0) are the player's bodies, skin, eyes and hair, and **Universal Animation Library 1 and 2** (Quaternius, CC0) its animations (see below).

Each terrain layer is optional: if its textures are missing, that ground keeps its plain colour (`world/TerrainMesh.ts`). With all six layers, the terrain uses 12 textures, plus lighting and shadows: close to WebGL 2's guaranteed 16 per material. A further layer should replace one, or share a texture.

### Asset pipeline

Downloaded scans are far too heavy for a browser. The island tree alone is 2 million triangles and 4K textures. `scripts/build-assets.mjs` converts them into web-ready versions:

- **Trees:** most leaves are replaced by textured cards, and the rest is simplified into two levels of detail. The island tree goes from 2,085,000 triangles to 23,700 near and 1,900 far; the small tree from 2,062,000 to 14,500 and 1,200; the coconut palm from 164,600 to 8,500 and 2,800; the boulder from 66,000 to 4,000 and 660; the coastal rock from 813,000 to 24,400 and 3,250; the ferns from 800–2,400 to 650–1,700 and 80–240; the cabbage tree from 14,900 to 7,900 and 1,400; the fan palm from 3,400 to 2,350 and 780.
- **Awkward sources** are handled by options on the model's entry (documented above `MODELS`): `extract` takes named objects out of a whole scene, `flatten` merges a model split over several nodes, `transform` fixes a file that's lying on its side, in centimetres or off-centre, and `fbx.ignore` skips meshes such as a file's own LODs.
- **FBX models** (from 3ds Max, Sketchfab, etc.) are converted to glTF on the way in. Their original materials don't carry over, so you name the colour, opacity and normal images for each material in the model's `fbx` entry (see the palm and cabbage tree in `MODELS`).
- **Textures:** resized and converted to WebP. Normal maps must be OpenGL-style (Poly Haven and Megascans downloads already are, "ue" packs included); add `flipGreen: true` for a DirectX-style one.
- **Geometry:** compressed with meshopt.
- **HDR:** downsampled, and its sun position recorded.
- **Manifest:** everything is listed in `public/assets/assets.json`.

To rebuild, or after downloading more assets:

```bash
mkdir -p assets-src && cd assets-src
for z in ~/Downloads/*.zip; do unzip -o "$z" -d "$(basename "$z" .zip)"; done
cp ~/Downloads/*.hdr ~/Downloads/*.fbx .
cd .. && npm run assets
```

`npm run assets -- boulder character` rebuilds only the named models, textures or the character, and keeps the rest.

To add a new asset:

1. Add who made it to `CREDITS` in `scripts/build-assets.mjs` (title, author, source, licence; for CC BY also what you changed). A test fails while any licence is unknown.
2. Add it to `MODELS` or `TEXTURES` there, pointing at that credit.
3. Run `npm run assets`. This also regenerates `public/assets/CREDITS.md` and the in-game Credits page (Menu → Credits), which lists only the assets in use.
4. Bind it to a model name in `src/assets/bindings.ts`.

`assets-src/` is git-ignored; only the optimised output in `public/assets/` belongs in the repo.

Performance tricks already in place:

- Near trees use the detailed version, far ones the light version, chosen for each tree (`world/InstancedLayer.ts`). The graphics setting moves that distance.
- Shadows always come from the light version, using shadow-only copies on their own render layer.
- Plants are grouped into chunks that disappear past a set distance.
- Grass is placed by the GPU (see [Rendering](#rendering)), so it costs no CPU time.

### The character

The player is a realistic human made with MakeHuman (MPFB for Blender, CC0), animated with Quaternius' animation library. Both use Unreal-style bone names.

- **Bodies** (`scripts/blender/make_characters.py`): a man and a woman, each with eyes, brows, lashes and seven hair styles fitted to them. It needs Blender 4.2 or later with MPFB and its free `makehuman_system_assets` pack:

  ```
  blender -b --python scripts/blender/make_characters.py -- assets-src/mpfb
  ```

  The body shape is baked into the mesh before export.
- **Build** (`scripts/build-character.mjs`, run by `npm run assets`; `npm run assets -- character` rebuilds only this part):
  - Each body becomes `models/character_<body>.glb`. The build grows a **T-shirt and shorts** out of the body mesh itself: it copies the torso and thigh triangles, pushes them out (looser towards the hems), smooths them, and removes the skin underneath. They keep the body's skin weights, so they bend with it, and the game colours them. Sleeve length, collar and hem heights are in `CHARACTER.clothes`.
  - Hair styles become plain meshes in the head bone's space (`character_hair.glb`), one per style and body. The game hangs them on the head.
  - The clips the game uses go into `character_anims.glb`: rotations, plus the pelvis position, which the game scales per body so feet stay on the ground. The build also measures how fast the walk, jog, sprint and swim clips travel, from the root-motion versions.
- **Fitting the clips**: the bodies' bones point other ways at rest than the clip skeleton's. When a body is first used, `CharacterRig` turns every clip to fit it with three.js's `SkeletonUtils.retargetClip` (about 0.1 s for all clips).
- **Look** (`modules/player/look.ts`): skin tone, hair style and colour, and clothes colours, saved with the game. The Character panel (`ui/CharacterPanel.ts`) changes it; the camera turns to face you while it's open. Saves from before keep their look; the old "buns" style became a ponytail, and the beard is gone.
- **Animation** (`modules/player/CharacterRig.ts`):
  - Walk, jog and sprint blend by speed and share one stride, so feet don't slide. Each is sped up or slowed down to match how fast you actually move.
  - Each activity (`PlayerAnim`) maps to a clip in `ACTIONS`: looped (chopping), or part of a clip stretched to the work time (bending down to pick up a stone). Content says which one an action uses (`anim` in `content/nodes.ts`). While working, the character turns to face what it's working on.
  - Tools (`modules/player/props.ts`) sit in the right fist only while they're used: an axe for chopping, a hammerstone for knapping, a spear for fishing.
  - Swimming lifts the body so the head stays just above the waves. Standing still for a while, the character folds its arms.
- Without the art (tests, or before `npm run assets`), the old blocky figure stands in.

### Rendering

`core/RenderPipeline.ts` draws the scene into a linear HDR buffer and tone maps it once at the end. Custom shaders must output linear colour and leave tone mapping to it. The order is:

0. On high and ultra, the island mirrored in the sea, at half resolution (`core/PlanarReflection.ts`). Only objects on `REFLECTION_LAYER` (`showInReflection` in `core/layers.ts`) are drawn there: terrain, trees, rocks, buildings, and the lights.
1. Everything solid, with its depth.
2. **Ambient occlusion** from that depth, with [N8AO](https://github.com/N8python/n8ao): soft shade where surfaces meet. It only darkens ambient light: solid materials write the sunlit share of their light into the alpha channel (`DIRECT_SHARE` in `world/groundLight.ts`). Cut-out leaves are left out, or tree crowns would turn black.
3. **See-through things** (water, rain, fire, build previews), drawn over the result. They can read the solid scene's colour and depth from `core/sceneTextures.ts`: the water uses them for refraction. Put new ones on `OVERLAY_LAYER` with `drawAsOverlay` (`core/layers.ts`). No lights reach that layer, so their materials must light themselves.
4. **Bloom** (`core/Bloom.ts`), then tone mapping (Khronos Neutral).


- **Sun and shadows** (`world/Sky.ts`): three.js's `SunLight` fits two shadow cascades to the view. Light tree stand-ins for shadows live on `SHADOW_PROXY_LAYER`, which the shadow camera must have enabled.
- **Sky** (`world/skyShader.ts`): the sky and clouds are one GLSL function of direction. The dome draws it and the water reflects it, so they always match.
- **Sky light** (`DayNightRig.updateLight` in `world/Sky.ts`): the ambient light is made from the sky dome itself, drawn into a small cube map (with the sunlit ground below the horizon) and blurred. It's redone whenever the sun has moved or the clouds have changed enough to notice, so dawn, dusk and storms colour the shade. At night a plain hemisphere light takes over.
- **Leaves** (`world/materials.ts`): sunlight shines through them, in the sun's colour and respecting shadows. The asset build also works out how much the leaves of a plant shade each other (`scripts/crown-shade.mjs`) and stores it per vertex, so crowns are dim inside for free. Small leaves get the normals of their place in the crown, which makes it look like one soft volume. Asset materials count as leaves by name (`LEAF_MATERIALS` and `CROWN_MATERIALS` in `AssetLibrary.ts`); switch the shading on for a new plant with `crown` in `scripts/build-assets.mjs`.
- **Grass** (`world/GrassField.ts`): two patches follow the camera, a fine one and a coarse one. The vertex shader places every blade using the terrain's height and cover, and takes its colour from the ground. It's only visual, and never saved.
- **Undergrowth** (`placeUndergrowth` in `world/IslandGenerator.ts`): patches of ferns, calatheas, seedlings and saplings fill the jungle. Each patch is several plants merged into one model by the asset build (`patches` in `scripts/build-assets.mjs`). They're only visual, aren't saved, keep away from things you can pick up, and disappear under buildings.
- **Quality** (`core/graphics.ts`): low, medium, high or ultra, chosen in the pause menu and applied at once. It's stored per device, not in the save. Until the player picks one, the game starts on high with a dedicated graphics card and on medium otherwise. Except on ultra, `core/ResolutionGovernor.ts` also lowers the resolution while the game runs slowly, and raises it again when it can.
- **Ground light** (`world/groundLight.ts`): shadows of the drifting clouds, and dimmer ambient light under trees and buildings (`world.addShade`). Both are small textures read per vertex. A new lit material needs `applyGroundLight` (or `receiveGroundLight`) to match its surroundings.
- **Night sky**: NASA's star map, turning with the hours.
- **Cleared ground**: `world.clearGround(x, z, radius)` keeps grass and small plants off a spot, e.g. under a campfire, until you call the function it returns.

**Benchmark:** `?seed=1234&perf` waits for the GPU on every frame, so "Render + GPU" is the real cost of a frame even when the display caps the frame rate. The result also lands in `__benchmark` in the console. Only compare runs with the same GPU, resolution and quality.

**Two GPUs?** Browsers often pick the integrated one; the benchmark shows which. On Linux with an NVIDIA card, close Firefox completely and start it with `__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia firefox`.

### Weather

`modules/weather` is where everything reads the weather from (`Tokens.weather`): clouds, rain, storm, how wet the ground is, and lightning.

- `forecast.ts` works it out from the island's seed and the game time alone, so it's the same after loading or sleeping, and saves don't store it. Change how often it rains with the thresholds there.
- It drives the sky, cloud shadows and fog (`Sky.ts`, `groundLight.ts`), wet surfaces (`applyGroundLight`), wind in plants (`uGale`), wave height (`seaState` in `waves.ts`, shared by the water shader and swimming) and the sound mix.
- Rain and splashes (`world/Rain.ts`) are placed by the GPU around the camera. `building.roofs()` lists the spots that stay dry.
- `weather.rainAt(hours)` gives the rain at any game time. Fires and rain catchers use it (`modules/building/rain.ts`) to catch up after a long sleep. `stormAt` does the same for storms, which wear down thatch. What relighting and repairs cost is `relight` and `repair` in `content/buildables.ts`.
- Lightning is one soft swell per strike, on purpose: rapid flashing can trigger seizures.

### Sound

`modules/audio` plays recordings: surf, wind, rain, thunder, birds, crickets, campfires, gulls and footsteps. `mix.ts` decides how loud each one is from the place and the time of day; change the balance there. Surf is made of single waves overlapping at random, so it never sounds looped. Browsers stay silent until the player first clicks or presses a key.

The files in `public/assets/media/` come from `npm run media` (`scripts/build-media.mjs`, needs ffmpeg), which trims, levels and loops the downloads listed there. All sounds are CC0. To add one: save it in `assets-src/media/`, add its source and an entry in `SOUNDS`, run the script, and play it with `this.play('name', gain)`.

### Water and waves

Waves are a sum of five **Gerstner waves** (`world/waves.ts`). The same list drives two things:

- the water shader (`world/Water.ts`), which moves the ocean surface on the GPU;
- `waveHeight()` on the CPU, which gives gameplay the exact height of that surface.

The water shader sees the seabed (or a rock, or your legs) through the surface, bent by the waves, and dims it by how far the light travels through water: red goes first, so shallows look turquoise and depths blue. On top come the sky, the island mirrored in the sea (high and ultra), the sun's glitter and foam. `TerrainMesh.ts` draws the caustics on the seabed, and tints it itself only when the camera is under water.

So anything that asks `world.surfaceAt(x, z)` (swimming, the camera, later boats or floating items) matches what's on screen. Waves shrink with depth, so the lagoon stays calm and the open sea rolls. The ocean is a round mesh that follows the camera, dense up close and sparse far away.

To change the sea, edit `WAVES` in `world/waves.ts` (direction, steepness, wavelength). The steepness values must add up to less than 1, or crests fold over themselves. They add up to 0.29 now; staying well under 1 also keeps `waveHeight()` accurate.

### Physics

`world/Physics.ts` wraps [Rapier](https://rapier.rs), a WebAssembly physics engine:

- The terrain is a heightfield collider built from the island's own heights.
- Trees, rocks and building pieces add colliders (`physics.add(shape, owner)`); removing a piece removes its collider.
- The player is a capsule moved by Rapier's character controller. That handles walls, climbing steps (up to `stepHeight`), refusing slopes steeper than `maxSlopeDeg`, and sticking to the ground going downhill. All three are set in `config.ts`.
- Shapes: upright cylinders, boxes, ramps, and triangle meshes (`kind: 'mesh'`, used for the coastal rocks).
- Queries: `raycast`, `groundHeight`, `overlapsCircle` and `ownersInBox`. Building placement uses these.

Rapier and the art both load behind the start screen, so a game usually starts right away. Rapier ships as its own file (about 1.7 MB gzipped), so it doesn't slow down the first page load. The world steps it once per frame from `WorldModule.update()`. Dynamic bodies (falling trees, floating crates) can be added later through the same `PhysicsWorld`.

### Saves

`SaveManager` stores `{ version, seed, modules: { [id]: slice } }`. The island is regenerated from the seed, so only *changes* are saved (gathered nodes, placed pieces…). When a module's save format changes, bump `SAVE_VERSION` in `core/SaveManager.ts` and add a migration in `main.ts`.

Resources are saved by their position in the island's resource list. So when you add a new kind of resource, give its spawn rule `late: true` (see the cabbage tree in `content/nodes.ts`). It's then placed after everything else with its own random numbers, and existing islands and saves stay valid. A unit test checks this.

### Example: adding puzzles later

Puzzles were deliberately left out of the base game, but the hook is in place:

```ts
// src/modules/puzzles/PuzzleModule.ts
export class PuzzleModule implements GameModule {
  readonly id = 'puzzles';
  start(ctx: GameContext) {
    ctx.events.on('progression:milestone', ({ id }) => {
      if (id === 'fresh_water') this.openAqueductPuzzle(ctx);
    });
  }
  save() { return { solved: [...this.solved] }; }
  // …
}
```

Add it to `createModules()`. Nothing else needs to change. A puzzle can pause the game (`Tokens.game.setPaused`), open its own UI panel (`ui.registerPanel` / `ui.openPanel`), and hand out rewards through the inventory service.

## Ideas for next steps

- Durability for walls and floors; durability for tools and pieces
- Floating items and a raft, using `surfaceAt` for buoyancy
- Farming (coconut sprouts, taro), clay and a kiln, more tool tiers
- Raft or canoe to reach the neighbouring islets at low tide
- More art: a straw hat and other clothes for the character; compressed KTX2 textures for faster loading
- Touch controls for phones
