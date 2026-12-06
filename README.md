# Faultline Flight

Faultline Flight is a browser flight and destruction sandbox with five fictional environments and twelve aircraft. It uses Three.js for rendering, Rapier 3D WASM for rigid-body physics, Web Audio for sound, and Blender for aircraft and scenery models.

```text
crash-voxel/
├── README.md
├── vercel.json
├── dist/
│   ├── index.html
│   ├── styles.css
│   ├── main.js
│   ├── simulator.js
│   ├── renderNodes.js
│   ├── graphicsSettings.js
│   ├── tabletShaders.js
│   ├── physics.js
│   ├── nearbyStructures.js
│   ├── aerodynamics.js
│   ├── aircraft.js
│   ├── flightFailures.js
│   ├── airframeDamage.js
│   ├── fragmentField.js
│   ├── crashLoads.js
│   ├── groundImpact.js
│   ├── groundCrushContact.js
│   ├── crushLattice.js
│   ├── airfield.js
│   ├── harborScenery.js
│   ├── cinderBasin.js
│   ├── destructibleWorld.js
│   ├── sceneryDetails.js
│   ├── sceneryDamage.js
│   ├── sectionBatches.js
│   ├── jayaLandmark.js
│   ├── groundCrater.js
│   ├── terrainSurface.js
│   ├── terrainData.js
│   ├── terrainWorker.js
│   ├── towerBatches.js
│   ├── towerBreach.js
│   ├── shards.js
│   ├── impactReport.js
│   ├── occupants.js
│   ├── particles.js
│   ├── audio.js
│   ├── inputControls.js
│   └── assets/
│       ├── airframes.json
│       ├── flight-apron.png
│       ├── environments.png
│       ├── atlas.glb
│       ├── atlas.png
│       ├── vortex.glb
│       ├── vortex.png
│       ├── kestrel.glb
│       ├── kestrel.png
│       ├── titan.glb
│       ├── titan.png
│       ├── meridian.glb
│       ├── meridian.png
│       ├── wren.glb
│       ├── wren.png
│       ├── sovereign.glb
│       ├── sovereign.png
│       ├── orin.glb
│       ├── orin.png
│       ├── lumen.glb
│       ├── lumen.png
│       ├── a380.glb
│       ├── a380.png
│       ├── dash8.glb
│       ├── dash8.png
│       ├── md11.glb
│       ├── md11.png
│       ├── scenery-kit.glb
│       ├── jaya-heights.png
│       └── cinder-basin.webp
└── tools/
    ├── build_airframes.py
    ├── build_scenery.py
    └── serve.mjs
```

## Run

```sh
node --preserve-symlinks --preserve-symlinks-main tools/serve.mjs
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173/) in a browser with WebGL 2. Three.js compiles the material and post-processing shaders for WebGL 2. The project uses pinned CDN imports and requires internet access on first load. The contents of `dist/` can also be served by any static HTTP host.

To test on an iPad on the same private network, append `--host=0.0.0.0` and open the computer’s network address on port 5173. Touch controls work without a motion sensor. Browser motion permissions can require HTTPS.

## Deploy on Vercel

Import the GitHub repository and leave **Root Directory** at the repository root. The checked-in `vercel.json` serves `dist/` directly with the **Other** framework preset and empty install and build commands. The entry point is `dist/index.html`, served at `/`.

## Flight controls

| Action | Keyboard or mouse |
| --- | --- |
| Pitch and roll | W/S and A/D, arrow keys, or drag the flight view |
| Yaw | Q/E |
| Change throttle | Shift/Ctrl |
| Cycle flaps | F |
| Landing gear | G |
| Airbrake / wheel brakes | B / hold Space |
| Camera / quarter-speed time | C / T |
| Aircraft failures | M |
| Pause / restart / flight deck | P / R / Esc |
| Fighter canopy and seat / cargo ramp | J |

The **Controls** dialog lists gamepad mappings. Tap **Touch** in the flight toolbar to show the stick, throttle, and function buttons. If enabled in **Settings**, the tilt reference is captured when the simulator receives the first sensor reading after launch.

**Automatic** uses the Tablet graphics profile on iPad and other touch-first devices. Tablet adjusts render resolution when frame rendering falls behind. Tablet and Low Quality use Three.js’s direct WebGL 2 renderer with the preset effects. Advanced lighting, post-processing, and MSAA use Three.js’s node renderer with its WebGL 2 backend. **Medium** adds lighting and shadows at a lower render cost than High. **High** adds cloud rim lighting, ocean glints and wave crests, higher-resolution shadows, and cinematic color grading. Low Quality fixes resolution at a lower setting.

Open **Settings → Advanced Graphics Settings** to override individual preset values. Edits are saved locally and apply to the next flight. **Reset to preset** clears the overrides. MSAA uses the highest sample count the device supports at or below the request. The panel reports the sample count from the last flight. Image and camera motion blur have independent shader sample counts.

The loading screen follows asset loading, terrain generation, aircraft assembly, and the first rendered frame. The terrain worker builds the terrain arrays and normals while aircraft and scenery assets load. Tablet uploads a compact terrain mesh with 16-bit indices and keeps the full-resolution collision surface for landing and impact calculations.

Add `?perf=1` to the game URL to enable local performance counters. The `data-performance` attribute on the `surface` canvas reports FPS, render pixels, draw calls, render path, active nearby structure colliders, CPU render time, GPU fence wait, and average time per physics step for flight forces, the Rapier solver, ground crush, and impact handling. `data-load-ms` measures time from launch to the first submitted frame.

Open **Failures** in flight to cut power to one engine, trigger an **Engine Flameout**, reduce control authority, or jam the landing gear. A flameout immediately removes thrust from one working engine and adds drag. Choose **Random failures** under **Settings → Flight mode** to get one surprise fault 25–55 seconds into the flight. Restarting clears all active faults.

## How the simulation works

- A 120 Hz fixed step integrates gravity, aerodynamic forces, joint loads, suspension, and impacts. The wings model delayed stall and recovery separately on each side, with ground effect and propeller slipstream at low speed.
- A steep nose impact brakes the nose locally while the middle and rear carry forward. A soft-body lattice in each affected section drives the compressed skin and collision hull. Closing joints absorb energy and transfer momentum until they tear. Detached pieces retain their motion, and further collisions between sections can add crushing damage. Large pieces remain rigid bodies while hundreds of light fragments tumble through the debris field. Hard ground impacts produce dust, fires, and, for a steep strike, a crater.
- Harbor Point uses one graded surface for the runway, taxiway junctions and apron. Their pavement and paint share a texture. Along the shoreline, buoyancy and drag build as each part enters the water, with separate splash, wake, and impact responses.
- Towers in Glass District and the Jaya Heights high-rise blocks use localized façade damage. Small debris can chip a face. In a heavy breakthrough, swept collision tests release the affected cells, and dust can vent through the far side if the opening reaches it.
- Coldfall Range has hillside hamlets and lookout posts, and Cinder Basin has outposts and sandstone formations. Jaya Heights has tropical streets, canal walks, a breakable viaduct, and twin towers linked by a sectional skybridge. Harbor Point cargo containers and crane booms also break under impact. Spatial render batches can skip out-of-view cells and distant detail. The physics world activates fixed structure colliders around the moving aircraft and debris, including the remaining cells of a damaged building.
- The Sovereign S-88 is a four-engine jumbo with an upper cabin, the Orin N-70 is a single-aisle twinjet, and the Lumen L-31 is a long-haul widebody. The Vortex, Wren, and Kestrel have stronger wing joints to carry flight and scrape loads.
- Three.js renders metallic and roughness materials, camera-following sun shadows, procedural cloud layers, water, bloom, and four camera modes. Audio uses oscillators and filtered noise. Spoken warnings use the browser’s speech synthesis when available.
- Impact Analysis records four seconds of simulation after a substantial impact. Open it from the flight view during recording or once it is ready. The report includes speed, pitch, peak deceleration, impact impulse, structural damage, and an event timeline. The fictional occupant model uses each occupied cabin zone’s recorded acceleration, deformation, damage, and exposure to fire or water. The per-zone and overall counts are repeatable for the same flight data.

Aircraft and structural coefficients are tuned for fictional game scenarios. Rigid-body joints drive fracture, and the renderer deforms the affected meshes.

## Regenerate Blender assets

The game already includes the exported GLBs and thumbnails. Pass airframe IDs after `--` to export selected aircraft. The scenery exporter generates the shared prop kit and Jaya Heights map thumbnail.

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe' --background --factory-startup --python-exit-code 1 --python tools/build_airframes.py
& 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe' --background --factory-startup --python-exit-code 1 --python tools/build_scenery.py
```

The [flight deck](https://www.figma.com/design/OjJh8WuGqGfJKMIcBo2GPk?node-id=1-2) and editable [impact report](https://www.figma.com/design/OjJh8WuGqGfJKMIcBo2GPk?node-id=2-8) are available in Figma.

The built-in ImageGen tool supplied the menu art. The briefs were a low, front-quarter view of a fictional widebody on a rain-slick apron at dusk, and an aerial triptych of a fictional waterfront city, coastal airport, and snowy alpine range.
