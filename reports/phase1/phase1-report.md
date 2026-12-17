# Phase 1 Report — Fences Fixed at the Generator, Land-Use Layer

Scope kept: the current **11,482 procedural houses**. OSM footprints were **not** reintroduced (and never at x1.4; x1.0 only if ever used). No houses were removed or moved (see Affected ids). All fixes are in the generator (`SabonGariCity.ts`), reproducible, with a manual overrides file.

## Are the roads real OSM? (public-description verdict)
Road **centrelines are real OpenStreetMap ways**: `scripts/import-sabon-gari-osm.mjs` downloads the OSM API bbox for Sabon Gari (8.527–8.548, 11.958–12.036), keeps drivable highway ways with their `way/<id>` ids and names, projected to metres in `sabon-gari.json` (1,717 roads). Widths are **game-assigned** (Google-measured hierarchy in the importer, not OSM width tags), a few names are canonicalised by geometry (e.g. the Court Road corridor), duplicate Court carriageways are dropped, and `SabonGariMap` adds junction-repair snaps/connectors so the graph is fully driveable (7,440 network edges, 2,219 junctions).
**Accurate public wording:** "road layout follows real OpenStreetMap centrelines with game-tuned widths and connection repairs." Houses are procedural (not real footprints).

## Phase 0b — cross-layer overlaps (what you saw in-game)
Generated houses vs every other building-like layer, measured exactly:
- Houses vs rendered hotel/Coolio footprints (Cacid, Royal Park, Chilla, Milton Park, Denco, Gab ×2, Central, Royal Tropicana, Coolio): **0 overlaps**.
- Landmarks: **0** exist in the Sabon tile. Buyable properties: **0**. There are no separate shop/school/gatehouse building layers in Sabon today — the only named-site buildings are the 9 hotels + Coolio (all rendered).
- Houses vs hotel compound AABBs (conservative, includes forecourts): 3 bbox touches, exact footprint overlap 0 — `way/588295893:b:4` (Royal Tropicana), `way/247220365:b:21` (Milton Park), `way/161831976:b:20` (Chilla). No action needed.
- **The "joined houses" you saw:** fence walls slicing through houses — **7,375** segment instances through *other* houses, **2,181** through their *own* house, **6** through Central Hotel Kano, plus 1,806 fence self-intersections (incl. duplicate spine walls from asymmetric pairing). Walls through houses make buildings look merged. All fixed below.

## Fix approach (implemented)
Lot-based fences in `buildCompoundWalls`:
- Each house now has a **lot polygon** (frontage corners + spine corners), recorded in `group.userData.sabonGariLots` for Phase 2/3.
- **Party walls follow lot edges**: parallel to the house axis from the frontage corner to the spine line (no more diagonal runs to far spine corners), capped at **40 m**, thin **0.2 m** colliders.
- **Every fence segment is clipped**, not dropped: exact convex clipping against all house + hotel footprints, and 1 m-sampled road-clearance clipping (≥0.2 m). Surviving spans are built; cut-away parts are recorded as gaps.
- **Chamfered corners**: where clipping trims a lot corner, a straight chamfer segment closes it if it itself survives clipping (8,347 houses have built chamfers; 15,369 chamfer spans built). Junction corners are cut, not holed.
- **0.05 m gate stub removed**: the gate's far hinge now lands exactly on the plot corner.
- **Metal spine pairing made symmetric**: if the chosen counterpart already has a spine segment, the house adopts that one segment instead of building a second crossing spine wall.
- **Gates** additionally require the gate span to survive house clipping (≥99%).
- **Manual overrides**: `src/game/world/data/sabon-gari-overrides.json` (`removeHouseIds: []`) applied in `generateSabonGariHouses`; ids/seeds stay stable for saves/missions.

## Before / after (audit re-run, same script)
| Metric | Before | After |
|---|---|---|
| Houses overlapping each other (any class) | 0 | 0 |
| Fence through other house (segments) | 7,375 | **0** |
| Fence through own house | 2,181 | **0** |
| Fence through hotel | 6 | **0** |
| Fence self-intersections | 1,806 | **0** |
| Fence entering a carriageway | 0 | **0** |
| Degenerate <0.3 m built segments | 9,335 | **0** |
| Party wall max length | 106.31 m | **40 m** |
| Party wall max angle off axis | 47.9° | **0°** |
| Skewed party walls >10° | 1,893 | **0** |
| Party walls >80 m | 1,028 | **0** |
| Houses with any missing segment | 2,762 | 5,351 (see note) |
| Corner plots with any missing segment | 1,236 / 3,235 | 1,975 / 3,235 (see note) |
| Enclosure gaps (lot corners) | 1,819 | 3,034 (see note) |

Note on "missing": counts are not directly comparable — before, a failing segment was dropped whole (1 record); after, clipping builds partial spans and records each cut-away gap. What matters: built party spans rose 17,971 → 25,177, frontage is now clipped spans + chamfers instead of holes, and remaining gaps are exactly the road/house keep-outs and the 40 m party cap — all recorded per house in `reports/phase0/audit-issues.csv` (dropped lengths after: front 31.8 km, party 74.7 km, spine 28.1 km, gate 11.6 km across the whole tile). Front gap remains exactly 15.0 m everywhere.

## Affected house ids
**Removed: none. Moved: none.** Phase 0b found no house blocking a road or duplicating another, so the overrides list stays empty. Houses whose fences changed form (clipped spans/chamfers) keep their ids; the full per-house record is in the audit CSV (filter by house id). The 3 conservative hotel-compound AABB touches and the 3 Central Hotel fence-crossing houses (`way/161832019:b:14`, `way/161832019:b:16`, `way/784150342:a:11`, `way/784150342:a:13`) needed no house moves — fences now clip around the hotel.

## Land-use layer (for Phase 2/3)
`node scripts/build-landuse.mjs` → `reports/phase1/landuse-summary.json` + `vacant-parcels.csv`:
- Roads: 7,440 edges / 2,219 junctions (runtime network).
- Reserved sites: 10 hotel/Coolio compounds with bounds (football fields: none reserved yet — Phase 3 selects from parcels).
- House lots: 11,482 polygons, 8.29 km² total (runtime: `group.userData.sabonGariLots`).
- Vacant land: 70,676 cells (10 m grid, outside lots/roads+2 m/hotel compounds+5 m) = 7.07 km² in 6,660 parcels; 2,164 parcels ≥500 m²; 903 parcels with ≥40×40 m bbox (Phase 3 must still apply its own ≥40×70 m rect fit + 15 m road buffer).

## Performance
- Node accounting (before → after): loaded triangles 8.18M → **8.15M**, colliders 278,315 → **278,620**, meshes/instanced unchanged (fence geometry was and remains merged: one compound-wall mesh + one instanced spine mesh; the 92k audit segment records are data, not draw calls). City build in Node: ~8.3 s (clipping optimised: path-sampled candidates + bbox prefilter; no double-clipping).
- Desktop frame at the audit viewpoint: 224 draw calls, 3.51M tris visible (includes the debug overlay's single line draw).
- **Phone FPS/memory: not measured this session — no device was detected over ADB** (checked twice, including after an ADB server restart). The APK builds and is ready at `9ja-roam-3d-debug.apk`; plug the phone in and say "install" for on-device `gfxinfo`/`meminfo` numbers before Phase 3 starts.
- **Phase 3 vegetation triangle budget:** ≤ **350k triangles loaded** across all variants (~1,000 low-poly trees at ~300 tris, one InstancedMesh per variant per 256 m tile), ≤120k visible per frame, ≤16 added draw calls, trunk colliders only for large trees (≤2,000, spatial hash). Total loaded cap 8.5M tris.

## Files changed (Phase 1)
- `src/game/world/SabonGariCity.ts` — lot-based party walls, segment clipping (roads + houses + hotels), chamfer corners, gate-stub removal, 40 m party cap, thin party colliders, symmetric spine adoption, lot recording, hotel keep-outs, overrides support.
- `src/game/world/data/sabon-gari-overrides.json` — new, empty removal list with rules.
- `src/game/Game.ts` — only the Phase 0 `?audit-fences` hook (unchanged this phase).
- `scripts/audit-houses-fences.mjs` — Phase 0b cross-layer checks, Phase 1-aware measures (penetration length, lot-corner enclosure, T-junction-aware self-intersection, dropped lengths).
- `scripts/build-landuse.mjs` — new land-use layer generator.
- `tests/sabon-gari-audit.test.mjs` — lot-layer assertions added.
- `reports/phase1/` — this report, before/after audit snapshots, land-use outputs.

## Verification
- `tsc --noEmit` clean; production build succeeds; Android APK builds (`assembleDebug` ✓).
- **Full test suite: 161/161 pass** (incl. sabon-gari-map 19/19, new audit test, camera/interior suites).
- Audit re-run: all acceptance zeros above.
- Screenshots: `?audit-fences` overlay verified in-browser at house `way/185718357:a:2` after the fix (colour-coded clipped spans + chamfers rendering over the frontage; 211,558 overlay verts).

## Known issues / intentional remainders
- Remaining fence gaps are intentional keep-outs (junction carriageways, house corners, 40 m party cap, spine shrink ladder) — each is a recorded gap with house id in the CSV. 705 spine segments remain shrunk (road clearance), 357 spines sit <2 m behind a rear facade (paired-spine geometry on narrow blocks; walls no longer cross houses).
- 6,140 built spans sit 0.2–0.8 m from a carriageway (clipped ends hugging junction corners) — minor severity, by design of clipping vs dropping.
- On-device FPS/memory pending phone connection (above).

## Next step
Phase 2 (enterable hotels + compounds) is unblocked by the land-use layer. Say **"proceed Phase 2"** to start, or **"install"** first for the on-phone FPS check.
