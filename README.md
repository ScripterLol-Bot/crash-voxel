# Faultline Flight

Faultline Flight is a browser flight and destruction sandbox set in three fictional environments. It uses Three.js for rendering, Rapier 3D WASM for rigid-body physics, Web Audio for sound, and Blender 5.3 for the four airframes.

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
│   ├── destructibleWorld.js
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
│       └── titan.png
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
| Pause / restart / flight deck | P / R / Esc |
| Fighter canopy and seat / cargo ramp | J |

The **Controls** dialog lists gamepad mappings. Tap **Touch** in the flight toolbar to show the stick, throttle, and function buttons. If enabled in **Settings**, the tilt reference is captured when the simulator receives the first sensor reading after launch.

## How the simulation works

- A 120 Hz fixed step integrates gravity, aerodynamic forces, joint loads, suspension, and impacts. Lift and drag act on the wings and tail, staying asymmetric when a control surface or engine is damaged or a section detaches.
- Each airframe has welded rigid bodies with contact- and load-driven separation. Detached pieces keep the velocity and spin they had at separation and continue to collide. Surface crumpling comes from visual mesh deformation.
- Harbor Point has an airport, shoreline, and buoyancy forces. Glass District has sectioned buildings and bridges with physics debris. Coldfall Range uses the same terrain mesh for rendering and collision, with snowfields and a valley floor.
- Three.js renders metallic and roughness materials, cascaded shadows, procedural cloud layers, water, bloom, and four camera modes. Audio uses oscillators and filtered noise. Spoken warnings use the browser’s speech synthesis when available.

Aircraft and structural coefficients are tuned for fictional game scenarios. Rigid-body joints drive fracture, and the renderer deforms the affected meshes.

## Regenerate airframes

The game already includes the exported GLBs and roster thumbnails. To edit geometry, change the Blender generator or the aircraft definitions, then rerun the exporter with Blender 5.3.

```powershell
& 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe' --background --factory-startup --python-exit-code 1 --python tools/build_airframes.py
```

The menu composition is available in [Figma](https://www.figma.com/design/OjJh8WuGqGfJKMIcBo2GPk?node-id=1-2).

The built-in ImageGen tool supplied the menu art. The briefs were a low, front-quarter view of a fictional widebody on a rain-slick apron at dusk, and an aerial triptych of a fictional waterfront city, coastal airport, and snowy alpine range.
