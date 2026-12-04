# Faultline Flight

Faultline Flight is a browser flight and destruction sandbox set in four fictional environments. It uses Three.js for rendering, Rapier 3D WASM for rigid-body physics, Web Audio for sound, and Blender for the six airframes!

```text
crash-voxel/
├── README.md
├── vercel.json
├── dist/
│   ├── index.html
│   ├── styles.css
│   ├── main.js
│   ├── simulator.js
│   ├── physics.js
│   ├── aerodynamics.js
│   ├── aircraft.js
│   ├── flightFailures.js
│   ├── airframeDamage.js
│   ├── crashLoads.js
│   ├── airfield.js
│   ├── harborScenery.js
│   ├── cinderBasin.js
│   ├── destructibleWorld.js
│   ├── sceneryDamage.js
│   ├── groundCrater.js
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
│       └── cinder-basin.webp
└── tools/
    ├── build_airframes.py
    └── serve.mjs
```

## Run

```sh
node --preserve-symlinks --preserve-symlinks-main tools/serve.mjs
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173/) in a browser with WebGL 2. The project uses pinned CDN imports and requires internet access on first load. The contents of `dist/` can also be served by any static HTTP host.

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

Open **Settings → Graphics quality** and select **Low Quality** to reduce resolution, simplify terrain and water, and turn off dynamic shadows and post-processing. Collision geometry and flight physics use the same settings in both presets.

Open **Failures** in flight to cut power to one engine, reduce control authority, or jam the landing gear in its current position. Choose **Random failures** under **Settings → Flight mode** to get one surprise fault 25–55 seconds into the flight. Restarting clears all active faults.

## How the simulation works

- A 120 Hz fixed step integrates gravity, aerodynamic forces, joint loads, suspension, and impacts. The wings model delayed stall and recovery separately on each side, with ground effect and propeller slipstream at low speed.
- Impact impulse, approach speed, and contact direction drive damage. Loads travel through connected sections and fade with distance. Fuselage joints can compress under axial loads before they tear, and heavy contact absorbs excess rebound while preserving slide and rotation. In a fast, steep ground strike, the aircraft carries its remaining momentum into a deep crater with its own collision surface. Sections crumple and release tumbling panels before breaking apart. Flames and wreckage remain in the bowl after the dust spreads.
- Harbor Point has a continuous taxiway, runway exits, stand markings, a graded apron, a container port, and a coastal town. Along the shoreline, buoyancy and drag build as each part enters the water, with separate splash, wake, and impact responses.
- Glass District has lit façades, plazas, and river crossings. Hard strikes can perforate individual façade sections and crumple or tear the parts of the aircraft that meet them. A wing scrape concentrates damage at the wing. During a fuselage breakthrough, swept collision tests cut the opening and limit travel against intact cells. Crushed fuselage sections remain as physical wreckage, and dust follows the cut through the tower when the far wall opens. Tower cores resist more strongly, and slower contacts can chip or stop at the surface. Intact floors and fracture cells render in spatial instance batches. Coldfall Range has a river, wooded slopes, rock bands, and snowfields. Cinder Basin has desert mesas, a dry wash, a test runway, and range facilities.
- Three.js renders metallic and roughness materials, cascaded shadows, procedural cloud layers, water, bloom, and four camera modes. Audio uses oscillators and filtered noise. Spoken warnings use the browser’s speech synthesis when available.
- Impact Analysis records four seconds of simulation after a substantial impact. Open it from the flight view during recording or once it is ready. The report includes speed, pitch, peak deceleration, impact impulse, structural damage, and an event timeline. The fictional occupant model uses each occupied cabin zone’s recorded acceleration, deformation, damage, and exposure to fire or water. The per-zone and overall counts are repeatable for the same flight data.

Aircraft and structural coefficients are tuned for fictional game scenarios. Rigid-body joints drive fracture, and the renderer deforms the affected meshes.

## Regenerate airframes

The game already includes the exported GLBs and roster thumbnails. To regenerate them, run the Blender exporter. Pass airframe IDs after `--` to export selected aircraft.

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe' --background --factory-startup --python-exit-code 1 --python tools/build_airframes.py
```

The [flight deck](https://www.figma.com/design/OjJh8WuGqGfJKMIcBo2GPk?node-id=1-2) and editable [impact report](https://www.figma.com/design/OjJh8WuGqGfJKMIcBo2GPk?node-id=2-8) are available in Figma.

The built-in ImageGen tool supplied the menu art. The briefs were a low, front-quarter view of a fictional widebody on a rain-slick apron at dusk, and an aerial triptych of a fictional waterfront city, coastal airport, and snowy alpine range.
