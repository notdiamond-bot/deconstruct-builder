# Deconstruct Builder

Build your own 3D moment on a real Top Shot chassis. Pick the tier and parallel, then set the front image, name, jersey number, team colours, LED set cover, foil, glow and finishes. Export a snapshot, video renders or stills.

A static single-page site: React 19, Vite 8, three.js r186. The site has no backend. Models stream from Top Shot's public CDN, and uploaded images never leave the browser.

## Run

```bash
npm install
npm run dev        # http://localhost:5190
npm run build      # → dist/, deploy as static files
```

`node_modules` is currently a symlink to the sibling `topshot-deconstruct` project, to save disk space. Delete the link and run `npm install` for a standalone install.

## Refresh the parts index

```bash
npm run data:editions   # scripts/data/editions.json from the Deconstruct database
npm run data:parts      # public/data/builder.json: chassis, team logos, digits, colours
```

See [HANDOFF.md](HANDOFF.md) for how it all works.
