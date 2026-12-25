# Solstice Terrace — Interactive 3D Floating Archipelago

A lightweight, zero-bundler, real-time 3D floating archipelago built with **Three.js r186**, **custom GLSL linear HDR shaders**, **Rapier3D WASM physics**, **3D HRTF spatial audio**, an **autonomous elemental biome lifecycle engine**, and **animated rigged wildlife with FSM AI**.

Run locally or deploy straight to **Vercel**, **Netlify**, or **Render** as a static site — no build step required.

---

## Key Features

- **Expanded 2.1× Floating Archipelago** — 5 sculpted watertight islands (`Main Highland`, `East Solstice Shrine`, `West Orchard Terrace`, `North Bell-Arch Outpost`, `South-East Torii Islet`) linked by a seamless arched East Stone Viaduct, a curved **North Bell-Arch Skybridge**, a catenary West Rope Skybridge, and stepping stones, surrounded by bobbing karst shards, stalactites, a mossy grotto spring, and a moored lofted sky-skiff.
- **Autonomous Rigged & Textured Wildlife (`js/animals.js`)**
  - **4 Animated Foxes (`fox.glb` via `SkeletonUtils.clone`)**: 2 Red Foxes on the main meadows, a luminous ivory-gold **Shrine Kitsune** with a trailing spirit halo, and a Silver Orchard Fox — crossfading between `Survey`, `Walk`, and `Run`.
  - **2 Wild Highland Horses (`horse.glb`)**: animated gallop rigs with procedural chestnut bay and dappled palomino PBR coat textures.
  - **3 Tarn Pond Ducks (`duck.glb`)**: full-size (`0.74 m`, accounting for the asset's built-in `0.01` root matrix) waterfowl flock with wake ripples, foraging head-dips, preening, sleep-floating, cohesion/separation steering, and rain quacks.
  - **12 Rigged Flying Birds** (`stork.glb`, `parrot.glb`, `flamingo.glb`) + **6 plump PBR Fish** (`fish.glb`) gliding on centripetal Catmull-Rom loops + **12 alpha-cutout butterflies**.
  - **Skeletal Wildlife Behaviors & Persistent Dug Holes**: additive bone articulation on `fox.glb` powers alternating front-leg digging strokes (carving persistent, seasonally tinted 3D overturned-soil holes that wash smooth in rain), folded rear haunches when sitting, curled donut sleeping poses, and sweeping sniffing heads. Horses ease into a calm resting pose when sleeping; all land animals enforce static obstacle collision sensors, animal-to-animal separation, hard dry-land shoreline barriers, and gentle mass-scaled prop nudges.
  - **Distinct 5-Season Weather AI**: **Summer** drives animals toward cool tree shade & faster thirst; **Monsoon** wakes open sleepers to shelter under the Tea Gazebo, Windmill eave, or healthy leafy canopies (with 70% drier coats); **Winter** lets foxes play & dig in snow with frosty breath wisps while sleeping near the campfire or under cover; **Typhoon** blocks sleep entirely, prefers solid roofed sheds over swaying trees, and crouches bracing the wind (`Bracing Storm`).
  - **Third-Person Animal Follow & Playable Control**: dedicated **Wildlife 3P POV** selector (`0` cycles all 9 animals, `Esc` exits) with instant camera snap, live behavior status readout, drag-to-orbit, scroll/pinch zoom, eye-bubble anti-clipping, and optional **Control (`Enter`)** mode to steer any fox, horse, or duck directly (`WASD` move, `Shift` sprint/gallop/fast swim, `Space` hop/dabble, `E` dig, `Q` sit, `Z` sleep with weather rules, `X` sniff, `R` call).
- **Linear HDR Visual & Shader Pipeline (`js/shaders.js`)**
  - **HalfFloat HDR `EffectComposer`** → half-resolution `UnrealBloomPass` → ACES Filmic `OutputPass`.
  - **Triplanar karst terrain shader** with limestone strata bands, `F2 - F1` rock fracture cracks, height-blended meadow/cobble/cliff/wet-bed splatting, hanging moss, rain-splattered flat puddles (matte rain-dampened turf, zero glass glare), animated Voronoi riverbed caustics, localized ground scorch zones, Summer drought patches, Typhoon dust, and accumulating Winter snow.
  - **True 3D Volumetric Waterfalls** — closed rounded D-section dense core (`depthWrite: true`) wrapped in an outer frothy spray sheath (`FrontSide`), churning 3D crest foam rollers, and ballistic downwind wind swerve.
  - **True 3D Volumetric Fire & Wood Charring** — nested closed teardrop flame shells (outer crimson/orange mantle, swirling amber body, hot golden core) with vertex-displaced spiraling noise and Fresnel feathering (zero 2D stickers from any angle, including overhead), plus bottom-to-top procedural wood charring with pulsing Voronoi ember cracks, dynamic pooled orange `PointLight`s, cooling spark streaks, and expanding charcoal-to-grey smoke plumes.
  - **Alpha-Cutout Botanical Canopies & Rolling Meadow Grass** — procedural `512×512` broadleaf/pine-needle rosette cards with `customDepthMaterial` dappled shadows, radial canopy normal transfer, backlit SSS, aerodynamic windward-vs-leeward breeze gusts, and 9-blade curved grass tufts with traveling wind-sheen meadow waves.
  - **Handcrafted Architecture (`js/architecture.js`, `js/grammar.js`)** — CGA-lite `splitY` / `repeatArc` / `groundedBaseY` operators, watertight curved stone bridge ribbons with coping caps, procedural sRGB-corrected ashlar masonry, interior-mapped flickering hearth windows, gabled bell-arch shingle roof, hexagonal shoji-paper brass lanterns with crimson tassels, and carved stone garden lanterns (*tōrō*).
- **Autonomous Elemental Biome Cycle (`js/elements.js`)**
  - Fixed 12 Hz simulation across `wood`, `flora`, `stone`, and `glass`.
  - **Wood (Crates / Barrels)**: pristine → wet/dry → burning → sculpted ash mound with cooling embers → erodes in rain & wind.
  - **Trees**: mature → burning (trunk + canopy blaze, bark chars, leaves wither) → bare charred stump → awakens only when watered (`Monsoon` / `Typhoon` / `Rain Splash` / **Tide Relic**) → 3-stage botanical regrowth (**sapling sprout → trunk elongation & bark heal → staggered GPU per-branch bud unfurling** from bright chartreuse to mature color).
  - **Grass & Wildflowers**: scorch zones wilt blades into blackened stubs and shrink nearby blossoms; rain or the **Bloom Relic** heals the soil so flora sprouts back.
  - **3 Unique Elemental Solstice Relics (Zero Orb Spam)**: **Tide** (aquamarine — douses fires & waters stumps), **Ember** (amber — dries wet wood & radiates warmth), and **Bloom** (rose quartz — cleans scorch ash & bursts spring petals).
- **Rapier3D WASM Physics Engine (`js/physics.js`)**
  - Static trimesh colliders for all 5 islands & stepping stones, oriented box colliders for all bridges/decks/gazebo/jetty, cylinder colliders for trunks/pillars/tower, sphere colliders for boulders.
  - Fixed-timestep accumulator, seasonal friction (`0.75` dry → `0.42` Monsoon → `0.14` Winter ice), Typhoon wind drag impulses, low-G toggle, click-to-toss raycast impulses, **"Rules of Nature"** startup raycast grounding audit (`terrainHandles` filter after initial `world.step()`), **safe body-cap recycling** (`onRemoveBody` purges flame rigs, ash mounds, saplings & cloned materials before freeing WASM bodies), and **slope-aware Walk Mode** (`hit.normal.y >= 0.55` bypass so arched stone bridges climb effortlessly).
  - Decoupled **OrbitControls** (`orbitDesiredPos`) + local **camera-eye bubble anti-clipping** (zero feedback tug-of-war or target-ray teleports), plus smooth mouse wheel, laptop trackpad pinch (`ctrl+wheel`), mobile two-finger pinch, `+/-` zoom, WASD free-fly, and first-person Walk Mode.
- **Dynamic Seasons & Time of Day** — `Spring`, `Summer`, `Monsoon`, `Winter`, and `Typhoon` (plus `Auto Cycle Seasons` and continuous `Dawn → Golden → Dusk → Night` lighting, twinkling stars, crescent moon, lightning flashes, rain streaks, snowflakes, and swirling storm dust).
- **3D HRTF Spatial Audio & Adaptive BGM (`js/audio.js`)**
  - Headphone-accurate Web Audio `PannerNode` HRTF placement for waterfalls, tarn, campfire, windmill sails, wind-bell, birds, foxes (`yip`), highland horses (`whinny`), ducks (`quack`), physics impacts, ignite/sizzle SFX, footsteps, and thunder.
  - Adaptive 4-bar chord progressions (`F Lydian` day, `Dm7/Bbmaj7` dusk, `Cmaj9` night) with bowed bass drone, stereo shimmer delay, Winter celesta overtones, and weather-responsive filter cutoffs.
- **Built-in WebM Video Recorder** — records straight from the canvas (`canvas.captureStream(60)` + `MediaRecorder`).

---

## Architecture Overview

```mermaid
flowchart TD
    Main["js/main.js<br/>(Render Loop, HDR Composer, Camera State, HUD)"]
    Island["js/island.js<br/>(Heightfields, Radii, 5 Islands, Shards, Boulders)"]
    Grammar["js/grammar.js<br/>(CGA-lite splitY / repeatArc / L-System / Arch Ribbons)"]
    Arch["js/architecture.js<br/>(Windmill, 3 Bridges, Shrine, Torii, Skiff, Lanterns)"]
    Flora["js/flora.js<br/>(Fractal Trees, Leaf Cards, Grass, Flowers, Mushrooms, Vines)"]
    Shaders["js/shaders.js<br/>(Sky, Terrain, Water, Waterfalls, 3D Fire, Char, Foliage, Smoke)"]
    FX["js/effects.js<br/>(Water, Volumetric Falls, Campfire, Birds, Fish, Weather, Cloud Sea)"]
    Physics["js/physics.js<br/>(Rapier3D WASM, Walk Mode, Relics, Grounding, Eye Anti-Clip)"]
    Elements["js/elements.js<br/>(12 Hz Biome Engine, 3D Fire Rigs, Ash, Stumps, Relics)"]
    Animals["js/animals.js<br/>(Foxes, Kitsune, Horses, Ducks, FSM + Steering AI)"]
    Audio["js/audio.js<br/>(3D HRTF Spatial Mixer, SFX, Adaptive BGM)"]

    Main --> Island
    Main --> Arch
    Main --> Flora
    Main --> FX
    Main --> Physics
    Main --> Elements
    Main --> Animals
    Main --> Audio
    Arch --> Grammar
    Flora --> Grammar
    Island --> Shaders
    Flora --> Shaders
    FX --> Shaders
    Elements --> Shaders
    Animals --> Audio
    Animals --> Physics
    Elements --> Audio
```

### Project Structure

```
visual-island/
├── index.html          # Import map (Three.js r186 + Rapier3D) & glassmorphism HUD
├── style.css           # Responsive HUD, touch-action, vignette & loader styles
├── netlify.toml        # Static deploy headers (GLB MIME + caching)
├── vercel.json         # Static deploy headers (GLB MIME + caching)
├── assets/             # Local GLB 3D assets (fox, horse, duck, fish, stork, parrot, flamingo; unused lantern.glb)
└── js/
    ├── main.js         # Entry point, HDR post-processing, camera controller, season/time driver
    ├── island.js       # Procedural archipelago geometry & unified height/radius samplers
    ├── grammar.js      # Shape/split grammars, watertight bridge ribbons & parametric L-systems
    ├── architecture.js # Windmill, viaducts, skybridges, shrine, torii, gazebo, sky-skiff, lanterns
    ├── flora.js        # Fractal trees, alpha-cutout canopies, grass tufts, wildflowers, mushrooms
    ├── shaders.js      # Custom GLSL materials & onBeforeCompile PBR extensions
    ├── effects.js      # Tarn water, volumetric waterfalls, campfire, smoke, birds, fish, weather
    ├── physics.js      # Rapier3D WASM world, dynamic props, Walk Mode, grounding audit
    ├── elements.js     # Elemental lifecycle, 3D combustion rigs, charring, relics, regrowth
    ├── animals.js      # Rigged textured wildlife & decoupled FSM steering AI
    ├── audio.js        # Procedural Web Audio 3D HRTF spatial soundscape & adaptive BGM
    └── noise.js        # Seeded PRNG, fBM, ridged noise & Bridson Poisson-disk sampler
```

---

## Controls

| Input | Action |
|---|---|
| **Drag** | Orbit camera |
| **Scroll / Trackpad Pinch / Two-finger Pinch / `+` `-`** | Smooth zoom (cursor-targeted on wheel) |
| **`WASD` / Arrows (`Q`/`E` up/down, `Shift` sprint)** | Free-fly camera (or move in Walk Mode) |
| **`V`** | Toggle first-person Walk Mode (`Space` jump) |
| **Click crate / barrel / relic / boulder** | Toss physically with impulse |
| **`B` / `O` / `G` / `P`** | Drop crate / recall elemental relic / wind gust / reset props |
| **`F` / `U`** | Ignite dry wood or tree / rain splash (douse & regrow stumps) |
| **`0` / `Enter` / `Esc`** | Cycle third-person Animal Follow POV / take or release direct control / exit to Free Orbit |
| **`E` / `Q` / `Z` / `X` / `R`** | *(While controlling an animal)* Dig / Sit / Sleep / Sniff / Call (`Space` hop or dabble) |
| **`1–9`** | Camera presets (`Hero`, `Waterfall`, `Windmill`, `Bridge`, `Orchard`, `Outpost`, `Skiff`, `Underside`, `Canopy`) |
| **`C` / `Space` / `M` / `H`** | Cinema Tour / Pause / Audio On-Off / Hide HUD |

---

## Rendering & Engineering Techniques

| Area | Technique | Implementation |
|---|---|---|
| **Post-Processing** | Linear HDR `EffectComposer` + half-res `UnrealBloomPass` + ACES Filmic `OutputPass` | `js/main.js` |
| **Terrain & Cliff Shading** | World-space triplanar limestone strata, `F2 - F1` Voronoi fracture cracks, height-blended biome splatting, rain-splattered puddles, ground scorch & accumulating snow | `js/shaders.js`, `js/island.js` |
| **Water & Waterfalls** | Dual-layer closed D-section volumetric waterfall (`depthWrite` core + `FrontSide` spray sheath), ballistic wind swerve, animated Voronoi caustics | `js/shaders.js`, `js/effects.js` |
| **Combustion & Charring** | 3 concentric closed 3D teardrop flame shells with vertex-displaced spiral noise & Fresnel feathering; `onBeforeCompile` bottom-to-top wood charring with pulsing Voronoi ember cracks | `js/shaders.js`, `js/elements.js` |
| **Foliage & Distribution** | Bridson Poisson-disk sampling, `512×512` alpha-cutout rosette cards, `customDepthMaterial` dappled shadows, radial canopy normal transfer, backlit SSS, staggered GPU bud unfurling (`aClusterPos` + `uGrow`), 9-blade grass with wind-sheen wave | `js/noise.js`, `js/flora.js`, `js/shaders.js` |
| **Procedural Architecture** | CGA-lite shape operators (`splitY`, `repeatArc`, `groundedBaseY`), continuous curved masonry bridge ribbons, linear-to-sRGB corrected procedural ashlar textures | `js/grammar.js`, `js/architecture.js` |
| **Physics & Grounding** | Rapier3D WASM fixed-timestep accumulator (`60 Hz`), static trimesh/OBB/cylinder/sphere colliders, `terrainHandles`-filtered startup grounding audit, `onRemoveBody` lifecycle cleanup before WASM free | `js/physics.js`, `js/elements.js` |
| **Camera Controller** | Exclusive mode ownership (`tour` / `transition` / `walk` / `orbit`), decoupled `orbitDesiredPos`, local camera-eye bubble anti-clipping, cursor-targeted wheel & capture-phase pinch zoom | `js/main.js`, `js/physics.js` |
| **Wildlife AI & Rigging** | `SkeletonUtils.clone` with raw GLB accessor bounds normalization (avoiding skinned-mesh scaling distortion), decoupled FSM + steering behaviors, centripetal Catmull-Rom swim loops | `js/animals.js`, `js/effects.js` |
| **Spatial Audio** | Web Audio `PannerNode` (HRTF) 3D positioning for waterfalls, wildlife calls, campfire, chimes, impacts, footsteps & adaptive 4-bar chord progressions | `js/audio.js` |

---

## Performance & Optimization Highlights

- **Single-draw-call instancing** for grass tufts, wildflowers, stems, reeds, and pooled particle layers.
- **Half-resolution `UnrealBloomPass`**, ~**10 Hz shadow map refresh** (no 60 Hz shadow stalls during season blends), staggered **3 Hz shelter queries**, non-shadow-casting low soil rims, and a wide-hysteresis **rolling auto-DPR governor** (`0.75–1.5`, `4 s` cooldown) keeping navigation smooth without resize stutters.
- **Zero-allocation render loops** (hoisted scratch vectors, matrices, colors, and quaternions) and dirty-checked atmosphere/DOM updates.
- **Fixed-timestep physics** (`60 Hz` accumulator) and **12 Hz elemental chemistry simulation**.

---

## Run Locally

Because ES modules and GLB assets require HTTP (not `file://`), serve the directory locally:

```bash
python -m http.server 8765 --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/index.html`.

---

## Deploy (Static — Zero Build Step)

- **Vercel:** Run `npx vercel --prod` inside the repo (or import from GitHub — Framework: *Other*, Build command: *empty*, Output directory: `.`). Uses [`vercel.json`](./vercel.json).
- **Netlify:** Drag & drop the folder onto [Netlify Drop](https://app.netlify.com/drop) or connect the GitHub repo (Build command: *empty*, Publish directory: `.`). Uses [`netlify.toml`](./netlify.toml).
- **Render:** Create a **Static Site**, connect the GitHub repo, leave Build Command empty, set Publish Directory to `.`.

---

## Credits & Third-Party Libraries

- [Three.js](https://threejs.org/) (`r186`, MIT) & example models (`Horse.glb`, `Stork.glb`, `Parrot.glb`, `Flamingo.glb`).
- [KhronosGroup glTF-Sample-Assets](https://github.com/KhronosGroup/glTF-Sample-Assets) (`Fox.glb`, `Duck.glb`).
- [Rapier3D](https://rapier.rs/) (`@dimforge/rapier3d-compat`, Apache-2.0).

---

## License

Licensed under the [Apache License 2.0](./LICENSE).
