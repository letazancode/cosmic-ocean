# Elsewhere — The Cosmic Ocean

Wade through an endless, ankle-deep ocean that mirrors slowly turning galaxies. Every pixel and every sound is made in code.

**[▶ Play Live](https://letazancode.com/play/cosmic-ocean/)** · **[More Free Open-Source Assets](https://letazancode.com/free-assets#cosmic-ocean)**

![A spiral galaxy and an edge-on galaxy mirrored in calm water](docs/media/horizon-4k.png)

## What's Inside

100% procedural WebGL2 and Web Audio in about 848 KB of JavaScript. There are no external textures, 3D models, audio files or runtime CDNs.

- **Sky:** analytic spiral galaxies and nebulae baked to a 2048 cube map, with stars, fine dust and meteors drawn per pixel.
- **Water:** a real-time 2D shallow-water ripple wavefield with 4× MSAA planar reflections. Your steps leave wakes, and then the mirror re-forms.
- **Seabed:** cracked stone and organic cellular caustics.
- **Basalt sea stack:** a procedural stepped outcrop with a cobble shoal. The rock is solid, so you slide along its cliffs, and the open water around it never ends.
- **Crystal rift:** sunken smoky-quartz spires inside a deep cleft.
- **Leviathan:** a translucent 3D creature that glides through volumetric abyssal shafts.
- **Awakening:** an almond-curved, eye-opening start.
- **Camera:** a fluid-head look for mouse and touch.
- **Loading screen:** a smooth, GPU-composited cosmic emblem and progress bar.
- **Cosmic pace:** an optional `1× / 2× / 4×` setting for the turning sky, the meteors and the leviathan.

![Wading sends ripples through the mirrored galaxy](docs/media/wading-wakes-4k.png)

![Quartz spires inside the sunken rift](docs/media/rift-crystals.png)

![The leviathan banks through blue light below the surface](docs/media/leviathan-bank.png)

<img src="docs/media/mobile-portrait.png" alt="The galaxy and its reflection on a portrait phone screen" width="390">

## Performance & Footprint

| Resolution | Frame rate (RTX 4070) |
| --- | --- |
| 3840×2160, native | 127.6 FPS (rest) / 127.2 FPS (full run) |
| 2560×1440, native | 128.1 FPS (full run) |

- **Bundle:** one Vite JavaScript file, about 848 KB (847,994 bytes) before compression.
- **Hosting:** `base: './'` keeps asset paths relative, so the build runs from any subpath.
- **Screens:** responsive on desktop and mobile.

## Controls

| Action | Desktop | Mobile |
| --- | --- | --- |
| Move | `WASD` | Left thumb |
| Look | `Mouse` | Right thumb |
| Toggle run | `Shift` | `Run` button |
| Cycle cosmic pace (1× / 2× / 4×) | `T` | `Pace` button on the menu |
| Mute | `M` | Mute button on the menu |
| Pause | `Esc` | Pause button |

You can also set the pace in the URL with `?pace=2` or `?pace=4`.

## Quick Start

```bash
git clone https://github.com/letazancode/cosmic-ocean.git
cd cosmic-ocean
npm install
npm run dev
```

The dev server runs at `http://127.0.0.1:5213`.

```bash
npm run build     # type-check, then build to dist/
npm run preview   # serve the build
```

## Customization (`src/config.ts`)

Edit [`src/config.ts`](src/config.ts) to tune the scene:

- **Walk speed:** `MOVEMENT_CONFIG.walkSpeed` (`1.65` m/s).
- **Run speed:** `MOVEMENT_CONFIG.runSpeed` (`3.55` m/s).
- **Cosmic pace:** `PACING_CONFIG.defaultPace` and `PACING_CONFIG.presets` (`1×`, `2×`, `4×`).

## Architecture

Built with [Three.js](https://threejs.org/), TypeScript and Vite.

```text
src/
├── main.ts         Startup, menu and frame loop
├── Experience.ts   Connects the world, water, sky and post-processing
├── config.ts       Movement speeds and cosmic pace presets
├── telemetry.ts    Browser-console hooks to read and drive the scene
├── styles.css      Menu and touch layout
├── sky/            Galaxies, nebulae, stars and meteors
├── water/          Wavefield, surface, reflections and deep water
├── world/          Seabed, basalt, crystals, leviathan, movement and opening
├── post/           Post-processing pipeline
├── audio/          Synthesized Web Audio
├── controls/       Keyboard, mouse and touch input
└── core/           Shared state, noise, render passes and frame timing
```

## License

[MIT](LICENSE)
