# Deconstruct Builder: handoff

A custom 3D moment builder, split out of the Deconstruct site (`../topshot-deconstruct`, where it lives at `#/builder`) to launch as its own preview site. This document covers:
- where the models come from;
- how a build is assembled;
- every setting;
- the rules it keeps;
- how to refresh the data and deploy.

---

## 1. Rules

1. **Nothing from the donor moment shows unless a setting says so.** The chassis is a real moment's model. Its player photo, set art, video, glass print and team logo are all replaced before the scene is first shown. Only the selected team's logo is allowed.
2. **The name prints on the front glass only.** That covers the Player face and Idle, never over the number.
3. **The uploaded image stays in the browser.** The URL carries every other setting, so a build is a link.
4. **Don't copy Top Shot's shader code.** The shaders in `sindriMaterials.ts` are our own, written from the parameters each model ships in `EXT_dapper_data`.
5. **Never put the unannounced fragment product's name in output** (site, images, file names). Say "fragments".

---

## 2. Where the models come from

Everything is public on `assets.nbatopshot.com` with CORS `*`. Browsers fetch it directly. Scripts must send a browser `User-Agent` and `Referer: https://nbatopshot.com/`, or the CDN answers 403.

```
https://assets.nbatopshot.com/recipes/{setSlug}/{playUuid}/                  Standard edition folder
https://assets.nbatopshot.com/recipes/{setSlug}/{subedition}/{playUuid}/     a parallel's own folder
    recipe_default.json        the older Unity scene description (not used here)
    {playUuid}_sindri.json     Sindri doc: points at the model and the collectible's facts
    {playUuid}-sindri.glb      the whole Unity scene as glTF (path given by the doc's assets[sourceId=model])
```

- **Coverage:** Sindri models exist from Series 7 (2024-25) onward. Older plays can't be a chassis or a parts donor.
- **The Sindri doc** (`collectible`) has `team_colour`, `secondary_colour`, `glow_colour`, and an `image.team_logo` asset.
- **The .glb:**
  - Draco meshes and KTX2 textures. Decoders are served from `public/decoders/` (`draco/`, `basis/`).
  - Materials carry `EXT_dapper_data`: the shader name, params and texture transforms.
  - About 37 animations. Interactive: `Interactive_Intro/Idle/Top/Front/Left/LeftExit/Right/Bottom`. Plus `Turntable`, the `PlayerView/ScoreView/JerseyView/NFTView/LegalView` faces, `Complete` (cinematic) and video enter/hold/exit clips.
  - `KHR_animation_pointer` channels animate shader params, and `KHR_node_visibility` hides nodes. Three.js ignores both, so `sindri.ts` applies them.
  - Clip `extras` carry `glassMarkers` (which printed glass panel shows when) and `initialGlassFace`.
- **Broken images:** some .glbs have images with neither `uri` nor `bufferView`. 11 team logo models do, including Utah. `loadGlb` patches those to a blank PNG before parsing.
- **Parallels:** each parallel has its own folder and model, which adds its frame (`frame_<tier><mint>`): `base99` Club Collection, `common99` Blockchain, `common50` Hardcourt, `rare25` Hexwave, `rare10` Jukebox, `leg5` Galactic, `leg1` Omega. Older parallels (subs 1–10, 14) have no Sindri model.

### Finding editions
The scripts need the list of Series 7+ editions: set slug, subedition, play uuid, tier, team, player, parallel. That's `scripts/data/editions.json`, exported from the Deconstruct site's database by `scripts/export_editions.py`. The database is built in the main project from Top Shot's Atlas API (`scripts/fetch_atlas_editions.py` there). The Atlas bearer token is read from `ATLAS_TOKEN` or a gitignored `.atlas-token`; never commit it. To refresh: rebuild the main project's database, then run `npm run data:editions` here.

---

## 3. The parts index (`public/data/builder.json`)

`npm run data:parts` runs two scripts. Both read only each .glb's JSON header, by HTTP range request, so nothing is downloaded or copied.

1. **`scripts/build_builder.py`** writes:
   - **donors:** 31 chassis, one per tier × parallel. It prefers models with two number slots and NBA teams.
   - **teams:** 45 teams (NBA and WNBA). Each has the .glb whose `Team_Logo_Center_MODEL` holds its 3D logo, its colours, `logoImage` and `glow`. A logo belongs to the team with the most editions (historic teams reuse logos), All-Star logos are skipped, and league is by majority.
   - **digits:** a .glb holding each digit 0–9 (`<d>_Base`, `<d>_Wire`).
2. **`scripts/build_team_colours.py`** builds each team's `colours` palette from up to 16 Sindri docs. It keeps LED-worthy colours only, merges near-duplicates and adds official extras. Run it after `build_builder.py`, which rewrites the file.

3. **`scripts/build_designs.py`** replaces the Ultimate donors with one per design (`design` field): Signature (`NBA_Player_Holo_Video` front), Holo Foil (`NBA_Holo_Foil` front, the common build) and Skyline (team logo in the number's place, no digits). Ball-center Ultimates are skipped. Run it after `build_builder.py`.

Shared CDN helpers live in `scripts/topshot.py` (`get`, `glb_header`, `folder`, `editions`).

---

## 4. Code map

| File | What it does |
|---|---|
| `src/components/Builder.tsx` | The page: settings, URL state, dressing the chassis, exports |
| `src/components/Viewer3D.tsx` | The stage: renderer, studio light, bloom, orbit, clock, view chips, the record/still exports |
| `src/lib/sindri.ts` | Loads a Sindri .glb into an `InteractiveScene`: materials, visibility, clips and views, face squaring, and the `Customizer` (`scene.custom`) |
| `src/lib/sindriMaterials.ts` | Our three.js versions of Dapper's shaders, from `EXT_dapper_data` |
| `src/lib/panels.ts` | Canvas textures: name panel, front image, the LED board, foil ramps, blank glass |
| `src/lib/types.ts` | `MomentScene` |

### How a build is assembled
1. `Builder.load` fetches the donor's Sindri doc and builds the scene.
2. **Before the scene is shown**, it is dressed with every setting: glass panels, front image, LED cover, foil, glow, finishes, team logo and colours, digits, center logo, and the donor video cleared. The viewer adds the scene to the stage only after `load` resolves, so nothing of the donor ever flashes up.
3. Effects keep the live scene in step with later edits, each re-running when its inputs change.

### The Customizer (`scene.custom`)
| Method | What it does |
|---|---|
| `setFront(tex)` | Per-material override on the `Player_MODEL` front: holo layers, colour mask and authored foil off. Side panels printing the same image follow. Faces are matched by image index via `parser.associations`, because KTX2 and texture transforms make texture identity unreliable. |
| `setCover(tex)` | The cover on `Game_MODEL`, lit as an LED panel (emissive 0.85 on panel shaders, art gain 1.2 on holo). Other faces that printed the set art, such as Ultimate's crystal number panel behind the digits, go plain dark. |
| `setGlassFace(face, tex)` | Printed glass panels: Player, Jersey, Score, Category, Legal, None |
| `setIdleGlassFace('Player')` | Idle asks for `None`, which the Serial face also uses. This remaps it during `Interactive_Idle` only. |
| `setFacePanel(tex)` | The floor's `Face_Panel_Texture` (a donor legal render with a team mark) |
| `setTeam(team, palette, zones)` | Swaps the logo mesh in (the donor logo stays hidden until it lands), then colours each zone. Club Collection's frame (`NBA_FRAME_BASE99`, two materials tinted with the donor team's colours) takes the lead and second colours. On Skyline, the logo on `b_numberPanel` is replaced by ours (`Builder_Number_Logo`, via `fittedLogo`). Side logos on the cover face (`Team_Logo_Side*_MODEL`: Base Set / Club Collection, Metallic Gold LE, Holo Icon, Skyline) are hidden. |
| `setNumber(n, digits)` | Digit meshes from donors. One digit centres on `Number_Single_Pos`. Wire names come with or without `_MODEL`. |
| `setSideLogo(on, team)` | The team's 3D logo laid flat on the cover face under `b_logoPanel`, where Base Set seats its own (every chassis has the bone). Fitted to 0.67 wide, 0.0115 deep. Takes the chassis's logo material (Rare gold, Legendary pearlescent); Common's graphite becomes satin silver. |
| `setCenterLogo(on, team)` | Common chassis hold a generic `Ball`: replaced by the team logo |
| `setGlow(strength, pulse)` | Scales every team-colour light, with an optional breathing pulse |
| `setFoil({ ramp, amount, speed })` | Foil over the custom art |
| `setFinish('logo' or 'number', finish, colour)` | Gold, chrome, or tinted metal (team or custom; one material per part, recoloured in place). Wires keep their glow. |
| `clearVideo()` | Drops the donor's video entirely |

**Colour zones:**
- **Edges:** neon cage, cage-lit, LED trims and team point lights.
- **Number:** number wires and digit emission.
- **Court.**
- **Logo:** pearlescent reflections and team wires.

Each zone follows the lead colour unless it's set. Colours are normalised, then lifted by luminance (target 0.62, max 4×) so dark hues still bloom. Lights are painted through closures taking the glow strength, so the slider and pulse update them without walking the scene.

### Views
- Every chip hard-resets: camera home, cube to idle frame 0, then the view plays.
- **Idle** holds the front face square: `attachCamera` measures the root turn that squares `Player_MODEL` at idle frame 0.
- **Face views:** after one settles, the scene root turns about the cube's centre until the face nearest the camera sits flat and upright.

### The LED board (`ledBoard` in `panels.ts`)
- **On the jersey fabric (all tiers but Ultimate):** the cover takes a clone of the number panel's `NBA_JERSEY` material (tiled mesh and normal map, lit by the scene), so the Score and Serial faces match. `ledBoard(…, onMesh)` then draws a glow map only: black (no glow) with the waves as a soft light and the lettering on top. A shader tweak blanks the fabric under lit pixels so the letters read solid. `scene.custom.coverOnMesh` says which mode a chassis uses. Ultimate has no jersey fabric and keeps the LED board below.
- **Lettering:** Russo One (a heavy rounded-square block, the closest Google face to the 3D jersey digits), upright, tracked 4%. Drawn like the jersey numerals. It follows the number finish: `finishMetal` in Builder passes gold, chrome, team or custom as `ledBoard(…, metal)`, drawn as a metal gradient; Original keeps the pale lead colour.
- **Matrix:** 128 × 128 LEDs, styled like the jersey-number panel. The letters are not bulbs: they're drawn at full resolution on top, like the jersey numerals (pale lead-colour fill lit from above, dark inset line, thin bright rim, drop shadow), at `brightness(0.7)` so the board's glow doesn't bloom them white. The LEDs under them are off. The palette waves run near dark at 20%, over a faint floor in the lead colour so the dot grid stays visible, and the LEDs outlining the letters are off.
- **Drawing:** each frame writes one colour per LED into a 128² canvas, then draws it onto the 1024² texture twice: smoothly scaled underneath (glow) and pixel-scaled through a dot mask (bulbs). Animated boards tick at about 30 fps.
- **Styles:** Static, Flow, Pulse, Sparkle, Ticker.

### Front backdrop
Top Shot's fronts are layered art: a set background, the player cut out over it, sometimes a foreground. Galactic editions bake the streak background into each edition's own image (for example `…RhyneHoward_Standard_holofoil.jpg`), so there's no reusable layer to take. `frontTexture` in `panels.ts` draws our own backdrop in the team palette instead: Galactic (after the real parallel's `frame_leg5_holo_pattern`: broken vertical streaks and stars, dark behind the player, coloured by a fixed cyan→blue→violet→magenta sweep rather than team colours), Spotlight or Team Wash. Any front image with real transparency (`hasCutout`) goes on top, with a soft rim of the lead colour. A photo with its own background is used as it is.

### Foil
The holo shader looks the foil up along a colour ramp by view angle. Ours are drawn by `foilRamp`: Rainbow, Gold, Chrome, Galactic and Team. On custom art the foil runs in a band in from the edges, with a faint sheen across the middle, so it frames the image rather than crossing the subject.

---

## 5. Settings and URL keys

| Key | Default | Setting |
|---|---|---|
| `tier`, `sub` | Rare, 20 (Jukebox) | Chassis tier and parallel (subedition id) |
| `design` | (first) | Ultimate build: Signature, Holo Foil or Skyline. Shown when a tier × parallel has more than one donor. |
| `team`, `colour` | Minnesota Timberwolves, 0 | Team, and which palette colour leads |
| `lead` | (none) | Custom lead hex (Colors panel picker or eyedropper). Goes first; the team's colours mix in behind it. Cleared when a team swatch or a new team is picked. |
| `center` | logo | `ball` keeps a Common chassis's basketball |
| `side` | 0 | 1 = team logo on the cover face (Side Logo toggle). Hides the cover text. Follows the logo finish. |
| `name`, `number` | Your Name, 23 | Glass name; 1–2 digit jersey number |
| `backdrop` | none | galactic, spotlight, wash or none: drawn behind a front image with a transparent background |
| `bright` | 1 | Front image brightness, 0.4–1.6. Double-click the slider to reset; never applied to the backdrop. |
| `sig`, `sigfont` | (none), dafoe | Typed signature, printed on the Player glass with the name. Faces (`SIG_FONTS` in panels.ts): dafoe (Brush), herr (Classic), delafield (Elegant), apple (Pen), zeyada (Quick). A drawn signature stays local. |
| `cover`, `led`, `coverlit` | DECONSTRUCT, static, 1 | Cover text (empty = no text, plain fabric or board), animation and Text Glow 0.5–2 (`coverGain` = 1.2 × it drives the panel's emission; the waves are drawn down by the same factor so only the letters change) |
| `edges`, `numcol`, `court`, `logocol` | (lead) | Hex colour per zone |
| `glow`, `pulse` | 1, 0 | Glow strength 0.2–2; pulse on/off |
| `foil`, `foilamt`, `foilspeed` | off, 0.6, 1 | Foil ramp, strength, speed |
| `logofin`, `numfin` | original | original, gold, chrome, team (lead colour) or custom |
| `logotint`, `numtint` | ffc35a | Metal colour for a custom finish |
| `bg` | 05060a | Stage and render background |

The front image (`front`) is a local blob URL and never enters the link.

---

## 6. Export

All exports render square from the home framing, at 1:1 pixel ratio and 0.86× the home camera distance. While a render runs, the stage dims under a "Saving…" pill, and the canvas keeps `object-fit: contain`, so the square buffer never looks stretched.

- **Save Snapshot:** the view as it is now, as a PNG.
- **Video Render:** Idle and Turntable record one seamless pass of their loop. Cinematic plays `Complete` through and settles. Export renders offline: the live loop pauses, and each frame is stepped by exactly 1/30 s, rendered, and encoded with WebCodecs `VideoEncoder` (H.264) into an MP4 via `mp4-muxer` (`encodeMp4` in Viewer3D). A slow machine takes longer but never drops frames. Time-based effects (the LED cover) read `src/lib/clock.ts`, which export pins to the frame time; register them with `onTick`, never with their own rAF or `performance.now()`. Without WebCodecs it falls back to real-time `MediaRecorder` (MP4 or WebM). All at 1080². 
- **Still Images:** Front, Player, Cover, Logo and Number, as 1440² PNGs taken after each view settles and squares. "Transparent Background" drops the scene background; the floor stays.

---

## 7. Layout

A one-line centred top bar (the Deconstruct mark and name), then three columns:
- **Left: the moment, as numbered steps.** 1 Chassis, 2 Front Image, 3 Player, 4 Set Cover, 5 Signature. The main settings come first.
- **Centre:** the render, with its view chips centred along the top.
- **Right: the look, then export.** Colours, Glow, Foil, Finish, Background, Export. Export holds Save Snapshot with Copy Link, then Video Render, then Still Images.

Every panel is a collapsible `Section` (`<details>`). Set Cover, Signature, Glow, Foil, Finish and Background start closed, so at 1440 × 900 the default fits beside the render exactly.

The render sets the row height: square, at most `100vh − header − 40px`. Each settings column sits in an absolutely positioned `.builder-scroll`, so all three columns share one top and one bottom edge. A column scrolls inside itself when more panels are opened, and the last panel in each column stretches to meet the bottom.

Below 1180 px the render goes on top and the panels sit side by side; below 720 px everything stacks.

## 8. Deploy

- `npm run build` produces static files in `dist/` (about 4 MB, mostly three.js and the decoders). Any static host works (Vercel, Netlify, Cloudflare Pages). There are no server routes and no environment variables.
- Settings ride in the query string (`/?tier=…`), so no rewrite rules are needed.
- **Before going public:**
  - Confirm you're comfortable streaming Top Shot's models and team logos on a public site. Everything loads from their CDN and nothing is rehosted, but the site still displays their assets and team marks.
  - Add your own favicon, social preview image and analytics.
  - Code-split three.js if first-load size matters (Vite warns about the 500 kB chunk).
  - Confirm Firefox's WebCodecs MP4 path on a real Firefox (tested in Chromium with MP4 recording forced off).

---

## 9. Known limits and next ideas

- **Background removal was tried and removed.** BiRefNet-lite (115 MB) in the browser failed on a Mac: WebGPU allows only 10 storage buffers per shader stage where the model needs 11, and the WebAssembly fallback ran out of memory. If it returns, consider a small person model (MODNet) or a server route.
- **The season badge was tried and removed** at the user's request.

- Rare and below have an empty player overlay slot in the model, so there's no honeycomb backdrop on the 3D front.
- `NBA_Ultimate_Crystal` and `NBA_EllipseUltimate` use the glTF fallback material.
- Transparent stills keep the floor and court. A "cube only" option would hide them during the capture.
- **Ideas:**
  - Frame swap: put any parallel's frame on any tier (frames are separate meshes in each parallel's model).
  - Upload a custom cover image.
  - Choose the animation speed.
  - Share cards with a rendered still.

### Ultimate's front

Ultimate prints the front through `playerHoloVideo` (sindriMaterials.ts), which is unlit and adds a holo sheen from an environment image. Top Shot's own photos are graded dark for it, so custom art used to blow out and the brightness slider barely moved it (the flat sheen sat on top). On custom art the shader now scales the image by 0.62 and rides the sheen on the art's own luminance (`gain`, `sheen`, `sheenLift`). Measured in Player view: 50% 174, 100% 367, 150% 483, against Rare's 409 at 100%.

The Colors panel has eyedropper buttons beside each colour well where the browser supports the EyeDropper API (Chrome and Edge); elsewhere only the picker shows.


### Glow cage and auto views

- **Glass stays on the front too.** The glass (`b_glass`, `b_glassRotation`) also slides to the presented face in Top Shot's clips, taking the name with it. It's pinned with the cage, and on those views it keeps the front's panel (the name), so the name never leaves the front and never sits over the cover or number.
- **Cage stays on the front.** Each face clip moves the glow cage (`b_cageSubTransform` and the `sb_cage*` corners, under `b_root`) round to frame that face. On every face view except Player, `update` blends those bones to where PlayerView leaves them (sampled from the clip's last keyframe), so the cage stays on the front side while the cube turns. It blends in and out over 0.35 s.
- **Editing shows the face.** `ViewerHandle.show(id)` acts like clicking a view chip unless that view is already up. Front image, brightness, backdrop, name and signature bring up Player; Set Cover brings up Cover (clip ScoreView); the jersey number and its finish bring up Number (NFTView); the logo finish brings up Logo (JerseyView).
- **Ball-center chassis** (Rare Blockchain, Hardcourt, Galactic and Omega): the ball comes with a gold arrow (`b_logoArrowTransforms` / `Arrows`). `setCenterLogo` hides it along with the ball when a team logo takes the center, and shows it again with the ball.

## Hosting

- **Repo:** github.com/notdiamond-bot/deconstruct-builder (public, so Vercel's free plan deploys it), branch `main`. Never commit secrets.
- **Site:** https://deconstruct-builder.vercel.app, a Vercel project `deconstruct-builder` on the rjdiamond account (Vite preset, no environment variables). `.vercel/` holds the local link and is gitignored.
- **Deploying:** push to `main`; Vercel's Git integration deploys it. Commits must be authored as `richjdiamond@gmail.com` (set as this repo's local `user.email`): Vercel blocks commits whose email it can't match to the `rjdiamond` GitHub account, which is a collaborator on the repo. Don't deploy by hand with the Vercel CLI.

### Foil availability
The Builder foil lives in the `NBA_Holo_Foil` front shader only. Chassis whose front is `Moment_PhotoVideoPanel` or `NBA_Player_Holo_Video` (Common Standard, Common Club Collection, Fandom Astra, Rare Standard, Rare Animated, Ultimate Signature) can't show it; `custom.foilable` is false there and the Foil buttons are disabled with a note.

### Still exports
`fitFrame` in Viewer3D renders the settled pose, measures the subject against the background colour and pans/zooms (up to 8 passes) so it is centred with a 7% margin on its longer side.

### Import a Top Shot moment
`src/lib/topshotImport.ts` turns a pasted link into that moment's Sindri recipe. Edition links (`?edition=`) are looked up in `public/data/import.json` (built by `scripts/build_import_index.py` from `scripts/data/editions.json` plus the archive's `db.json` for on-chain set/play ids). Moment (serial) links find the mint on Flow: binary-search the block where `TopShot.totalSupply` passed the id, read `MomentMinted` (setID, playID, subeditionID), map to the edition. Current spork only, which covers every 3D-era (Series 7+) moment; older ones say they predate 3D models.

The imported recipe becomes the donor and shows as minted. `keepRef` holds the parts left original (front, name, cover, number, team); `load` and the live effects skip kept parts, and editing a setting that drives a part (`PART_OF`) releases it. The link rides in the URL as `moment`, so a shared link re-imports.
