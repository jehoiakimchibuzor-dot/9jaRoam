# Phase 0 — Sabon Gari Houses + Fences Audit

Deterministic audit of the playable world as built (`createSabonGariCity`) plus the raw OSM footprint scale hypothesis. No game data was changed. Regenerate: `node scripts/audit-houses-fences.mjs`. In-game overlay: load with `?audit-fences`.

## Scope and core finding on premises

- Playable houses: **11482** procedural rectangles from `generateSabonGariHouses` along road centrelines.
- Fence segments recorded by the builder: **71953**.
- Raw OSM footprints in `sabon-gari.json`: **14976** buildings, **1717** roads. These footprints are validated in `SabonGariMap.ts` but **never rendered** by `SabonGariCity` today; the "scaled x1.4" note in `NigerianBuildingFactory` is legacy. The scale hypothesis is therefore tested on the raw OSM set below.

## Houses

- Overlaps: duplicate **0**, nested **0**, partial **0**, attached-tight (no overlap, <0.35m) **0**.
- Minimum neighbour ring distance: **1.2004 m** (generator enforces 1.2 m).
- Minimum ring road clearance: **1.3004 m**; houses below the 1.3 m design clearance: **0**.

## Fences / compounds

- front: built **18833**, dropped by road guard **4131**, shrunk **0**.
- gate: built **9311**, dropped by road guard **2171**, shrunk **0**.
- spine: built **12430**, dropped by road guard **536**, shrunk **740**.
- party: built **17971**, dropped by road guard **4993**, shrunk **0**.
- Houses with any missing segment: **2762** (front 2257, gate 2171, party 2754, spine 536).
- Front gap (design 15 m): {"count":9608,"min":15,"p50":15,"p95":15,"max":15,"mean":15}
- Rear gap to spine: {"count":12966,"min":-4.7447,"p50":7,"p95":56.677,"max":80.8012,"mean":16.6468}
- House-to-party side gap: {"count":22964,"min":0,"p50":0.922,"p95":5.5305,"max":12.1544,"mean":2.5595} (design bands 0 m / 5 m)
- Party-wall angle off house axis (deg): {"count":22964,"min":0,"p50":0.931,"p95":13.2885,"max":47.8591,"mean":2.7935}
- Party-wall length (m): {"count":22964,"min":17.2419,"p50":31.9787,"p95":78.4352,"max":106.31,"mean":39.2945}
- Spine length minus (plot+1) (m): {"count":12966,"min":-21,"p50":0,"p95":3.2426,"max":5.836,"mean":-0.0099}
- Built fence entering a carriageway: **0**; below the 0.2 m guard: **0**; through another house: **7375**; self-intersecting pairs: **1806**.
- Corner plots (front corner <30 m from a junction): **3235**, of which with any missing segment: **1236**. The builder drops whole segments that fail clearance instead of cutting corners — that is the expected mechanism behind corner-plot holes.

## Phase 0b — cross-layer overlaps (all building-like layers)

- Named sites: **10** (coolio-resto-lounge, cacid-hotels, royal-park-sabon-gari, chilla-luxury-suites, milton-park-hotel, denco-hotel, gab-hotel-yakasai, central-hotel-kano, gab-hotel-city-road, royal-tropicana); rendered hotel/Coolio footprints: **11** polys from 10 layers. Landmarks: **0**, buyable properties: **0** (none exist in the Sabon tile today — shops/schools/gatehouses are not separate rendered layers; the only named-site buildings are the hotels + Coolio).
- Generated houses overlapping a rendered hotel footprint: **0**. Houses whose bbox touches a hotel compound AABB (conservative upper bound incl. forecourt): **3** — see issues of type house_inside_hotel_compound_bounds; exact footprint overlaps are the critical count above.
- Fence segments running through their **own** house (>0.5 m strict interior): **2181**. Through a hotel footprint: **6**.
  - central-hotel-kano: houseOverlaps=0 fenceCrossings=6 examples=
- Fixture layers (compound tree trunks, street-light poles, house-number plates) are colliders/fixtures, not buildings; plates sit on facades by design. Tree/light placement is road-clearance-checked in the builder but not attributed per house in the record; no building-scale overlap is possible from them.

## Are the roads real OSM?

- Road centrelines are real OpenStreetMap ways (way/ ids preserved in sabon-gari.json, imported from the OSM API for the Sabon Gari bbox). Widths are game-assigned (Google-measured hierarchy in the importer, not OSM width tags), names are OSM names with canonical overrides (e.g. Court Road corridor renamed by geometry), and SabonGariMap adds junction-repair snaps/connectors so the graph is fully driveable. Accurate public wording: "road layout follows real OpenStreetMap centrelines with game-tuned widths and connection repairs"; houses themselves are procedural, not real footprints. (OSM ways 1717, lines after canonical repair 1717, network edges 7440.)

## OSM scale hypothesis (x1.0 vs x1.4 about each centroid)

- x1.0: 117 overlapping pairs (212 buildings involved) of 7707 bbox-candidate pairs.
- x1.4: 17488 overlapping pairs (13071 buildings involved) of 25504 bbox-candidate pairs.
- **Verdict: CONFIRMED on raw OSM data: scaling x1.4 about each centroid creates 17371 additional overlapping pairs vs x1.0 (17488 vs 117).**

## Performance baseline (Phase 4 before-numbers, Node accounting)

- Draw calls approx **7965** (meshes 4255 + instanced 3710), instances **291351**, triangles **8179524**, colliders **278315**, geometry bytes approx **73164704**. Device frame time/memory to be measured in Phase 4.

## Issues by type

| type | severity | count | examples |
|---|---|---|---|
| fence_degenerate_segment | minor | 9335 | way/185718357:a:24; way/185718357:a:29; way/185718357:a:30; way/185718357:a:31; way/185718357:a:32; way/185718357:a:34; way/185718357:a:37; way/185718357:a:39 |
| fence_crosses_other_house | major | 7375 | way/185718357:a:2 <> way/247268984:b:59; way/185718357:a:4 <> way/247268984:b:57; way/185718357:a:24 <> way/185718360:b:72; way/185718357:a:24 <> way/185718360:b:71; way/185718357:a:27 <> way/185718360:b:68; way/185718357:a:29 <> way/185718360:b:67; way/185718357:a:29 <> way/185718360:b:66; way/185718357:a:30 <> way/185718360:b:66 |
| fence_missing_party_wall | major | 4993 | way/185718357:a:2; way/185718357:a:2; way/185718357:a:4; way/185718357:a:4; way/185718357:a:27; way/185718357:a:61; way/185718357:a:61; way/185718357:b:1 |
| fence_side_gap_unexpected | minor | 4265 | way/185718357:a:42; way/185718357:a:49; way/185718357:a:49; way/185718357:a:53; way/185718357:a:53; way/185718357:a:69; way/185718357:a:71; way/185718357:b:1 |
| fence_missing_front_segment | major | 4131 | way/185718357:a:2; way/185718357:a:2; way/185718357:a:4; way/185718357:a:4; way/185718357:a:27; way/185718357:a:61; way/185718357:a:61; way/185718357:b:1 |
| fence_crosses_own_house | major | 2181 | way/185718357:a:41; way/185718357:a:41; way/185718357:a:42; way/185718357:a:47; way/185718357:a:47; way/185718357:a:48; way/185718357:a:48; way/185718357:a:55 |
| fence_missing_gate | major | 2171 | way/185718357:a:2; way/185718357:a:4; way/185718357:a:27; way/185718357:a:61; way/185718357:b:1; way/185718357:b:3; way/185718357:b:4; way/185718357:b:5 |
| fence_party_wall_skewed | minor | 1893 | way/185718357:a:41; way/185718357:a:41; way/185718357:a:47; way/185718357:a:47; way/185718357:a:48; way/185718357:a:55; way/185718357:a:55; way/185718357:a:64 |
| fence_enclosure_gap | major | 1819 | way/185718357:a:41; way/185718357:a:41; way/185718357:a:48; way/185718357:a:48; way/185718357:a:55; way/185718357:a:55; way/185718357:a:69; way/185718357:a:69 |
| fence_self_intersecting | major | 1806 | way/185718357:a:48; way/185718357:a:69; way/185718357:a:71; way/185718357:a:71; way/185718360:a:25; way/185718360:a:30; way/185718360:a:59; way/185718360:a:62 |
| fence_absurdly_long_edge | major | 1028 | way/185718357:b:22; way/185718357:b:22; way/185718357:b:23; way/185718357:b:23; way/185718357:b:24; way/185718357:b:24; way/185718402:b:1; way/185718402:b:1 |
| fence_spine_shrunk | minor | 740 | way/185718357:a:42; way/185718357:a:47; way/185718357:a:64; way/185718357:b:1; way/185718357:b:27; way/185718357:b:43; way/185718357:b:82; way/185718360:a:79 |
| fence_missing_spine | major | 536 | way/185718360:a:35; way/185718360:b:32; way/185718394:a:2; way/185718394:a:3; way/185718402:a:26; way/185718402:a:28; way/185718402:a:59; way/185718402:a:85 |
| fence_tight_to_carriageway | minor | 390 | way/185718360:a:46; way/185718360:a:48; way/185718402:a:8; way/185718402:a:8; way/185718402:a:8; way/185718402:a:24; way/185718402:a:24; way/185718402:a:24 |
| fence_spine_too_close | major | 340 | way/185718357:a:37; way/185718357:a:41; way/185718357:a:49; way/185718394:a:6; way/185718394:b:1; way/185718394:b:2; way/185718394:b:2; way/185718402:a:56 |
| fence_crosses_hotel | critical | 6 | way/161832019:b:14 <> central-hotel-kano; way/161832019:b:16 <> central-hotel-kano; way/784150342:a:11 <> central-hotel-kano; way/784150342:a:11 <> central-hotel-kano; way/784150342:a:13 <> central-hotel-kano; way/784150342:a:13 <> central-hotel-kano |
| house_inside_hotel_compound_bounds | info | 3 | way/588295893:b:4 <> royal-tropicana; way/247220365:b:21 <> milton-park-hotel; way/161831976:b:20 <> chilla-luxury-suites |

## 50 worst cases

| # | type | severity | house | other | kind | metric | detail |
|---|---|---|---|---|---|---|---|
| 1 | fence_crosses_hotel | critical | way/161832019:b:14 | central-hotel-kano | spine | 6.99 | spine wall runs 6.99m through central-hotel-kano |
| 2 | fence_crosses_hotel | critical | way/784150342:a:11 | central-hotel-kano | spine | 6.99 | spine wall runs 6.99m through central-hotel-kano |
| 3 | fence_crosses_hotel | critical | way/784150342:a:13 | central-hotel-kano | party | 4.5 | party wall runs 4.5m through central-hotel-kano |
| 4 | fence_crosses_hotel | critical | way/161832019:b:16 | central-hotel-kano | spine | 4.49 | spine wall runs 4.49m through central-hotel-kano |
| 5 | fence_crosses_hotel | critical | way/784150342:a:13 | central-hotel-kano | spine | 4.49 | spine wall runs 4.49m through central-hotel-kano |
| 6 | fence_crosses_hotel | critical | way/784150342:a:11 | central-hotel-kano | party | 2.99 | party wall runs 2.99m through central-hotel-kano |
| 7 | fence_absurdly_long_edge | major | way/247082082:b:27 |  | party | 106.31 | party wall 106.31m |
| 8 | fence_absurdly_long_edge | major | way/247082082:b:27 |  | party | 106.31 | party wall 106.31m |
| 9 | fence_absurdly_long_edge | major | way/562349783:b:25 |  | party | 105.82 | party wall 105.82m |
| 10 | fence_absurdly_long_edge | major | way/562349783:b:25 |  | party | 105.82 | party wall 105.82m |
| 11 | fence_absurdly_long_edge | major | way/587489186:a:15 |  | party | 105.14 | party wall 105.14m |
| 12 | fence_absurdly_long_edge | major | way/587489186:a:15 |  | party | 105.14 | party wall 105.14m |
| 13 | fence_absurdly_long_edge | major | way/269585072:a:26 |  | party | 104.47 | party wall 104.47m |
| 14 | fence_absurdly_long_edge | major | way/269585072:a:26 |  | party | 104.26 | party wall 104.26m |
| 15 | fence_absurdly_long_edge | major | way/185718351:b:32 |  | party | 104.23 | party wall 104.23m |
| 16 | fence_absurdly_long_edge | major | way/185718351:b:32 |  | party | 104.23 | party wall 104.23m |
| 17 | fence_missing_party_wall | major | way/185718351:b:32 |  | party | 104.23 | party wall dropped by road guard |
| 18 | fence_missing_party_wall | major | way/185718351:b:32 |  | party | 104.23 | party wall dropped by road guard |
| 19 | fence_absurdly_long_edge | major | way/587489186:a:14 |  | party | 104.02 | party wall 104.02m |
| 20 | fence_absurdly_long_edge | major | way/587489186:a:14 |  | party | 104.02 | party wall 104.02m |
| 21 | fence_absurdly_long_edge | major | way/269585072:a:28 |  | party | 103.46 | party wall 103.46m |
| 22 | fence_absurdly_long_edge | major | way/269585072:a:27 |  | party | 103.1 | party wall 103.1m |
| 23 | fence_absurdly_long_edge | major | way/269585072:a:27 |  | party | 103.03 | party wall 103.03m |
| 24 | fence_absurdly_long_edge | major | way/187713462:b:3 |  | party | 102.75 | party wall 102.75m |
| 25 | fence_absurdly_long_edge | major | way/187713462:b:3 |  | party | 102.67 | party wall 102.67m |
| 26 | fence_absurdly_long_edge | major | way/589107366:a:9 |  | party | 102.56 | party wall 102.56m |
| 27 | fence_absurdly_long_edge | major | way/589107366:a:9 |  | party | 102.56 | party wall 102.56m |
| 28 | fence_absurdly_long_edge | major | way/247082083:a:8 |  | party | 101.75 | party wall 101.75m |
| 29 | fence_absurdly_long_edge | major | way/477784669:b:34 |  | party | 101.65 | party wall 101.65m |
| 30 | fence_absurdly_long_edge | major | way/477784669:b:34 |  | party | 101.59 | party wall 101.59m |
| 31 | fence_absurdly_long_edge | major | way/587489186:a:12 |  | party | 101.59 | party wall 101.59m |
| 32 | fence_absurdly_long_edge | major | way/587489186:a:12 |  | party | 101.59 | party wall 101.59m |
| 33 | fence_absurdly_long_edge | major | way/588295897:b:6 |  | party | 101.47 | party wall 101.47m |
| 34 | fence_absurdly_long_edge | major | way/187713470:a:7 |  | party | 101.4 | party wall 101.4m |
| 35 | fence_absurdly_long_edge | major | way/187713470:a:7 |  | party | 101.4 | party wall 101.4m |
| 36 | fence_absurdly_long_edge | major | way/588295897:b:6 |  | party | 101.36 | party wall 101.36m |
| 37 | fence_absurdly_long_edge | major | way/247082083:a:8 |  | party | 101.32 | party wall 101.32m |
| 38 | fence_absurdly_long_edge | major | way/266422377:b:0 |  | party | 101.28 | party wall 101.28m |
| 39 | fence_absurdly_long_edge | major | way/266422377:b:0 |  | party | 101.28 | party wall 101.28m |
| 40 | fence_absurdly_long_edge | major | way/269585072:a:28 |  | party | 100.71 | party wall 100.71m |
| 41 | fence_absurdly_long_edge | major | way/588295897:b:1 |  | party | 100.42 | party wall 100.42m |
| 42 | fence_absurdly_long_edge | major | way/588295897:b:1 |  | party | 100.42 | party wall 100.42m |
| 43 | fence_absurdly_long_edge | major | way/185681251:a:1 |  | party | 100.34 | party wall 100.34m |
| 44 | fence_absurdly_long_edge | major | way/185681251:a:1 |  | party | 100.34 | party wall 100.34m |
| 45 | fence_absurdly_long_edge | major | way/161832021:a:72 |  | party | 100.27 | party wall 100.27m |
| 46 | fence_absurdly_long_edge | major | way/161832021:a:72 |  | party | 100.27 | party wall 100.27m |
| 47 | fence_absurdly_long_edge | major | way/562349783:a:3 |  | party | 100.07 | party wall 100.07m |
| 48 | fence_absurdly_long_edge | major | way/562349783:a:3 |  | party | 100.07 | party wall 100.07m |
| 49 | fence_absurdly_long_edge | major | way/185681462:a:10 |  | party | 99.93 | party wall 99.93m |
| 50 | fence_absurdly_long_edge | major | way/185681462:a:10 |  | party | 99.64 | party wall 99.64m |

## Proposed Phase 1 fixes (not yet applied)

- Missing segments are dropped whole by segmentClearOfRoad; Phase 1 should clip/shorten segments at the clearance boundary (corner cuts) instead of dropping, so enclosures stay closed near junctions.
- Spine shrink ladder: keep minimum spine length by shifting the spine toward the houses before shortening; only drop as a last resort and log it.
- Party-wall skew: snap spine segment endpoints to the plot centreline grid of BOTH pair members (canonical pair centre already exists for the segment; extend it to party endpoints).
- Any house removed/merged in Phase 1 must be listed by id with reason; counts before/after in the Phase 1 report.
- If OSM footprints are ever reintroduced, use x1.0 (or per-parcel fit with overlap rejection) — x1.4 measurably creates overlaps in the raw data.

## Assumptions

- Playable houses are the procedural rectangles from generateSabonGariHouses (18k scale), NOT the raw OSM footprints in sabon-gari.json, which are validated but never rendered in SabonGariCity. The x1.4 hypothesis is therefore measured on the raw OSM data set.
- Fence truth = segments recorded by buildCompoundWalls during createSabonGariCity (front/gate/party/spine with built/dropped/shrunk state), not a re-derivation.
- Design bands: front gap 15m (FRONT_YARD_METRES), house-to-party gaps 0m (flush side) or 5m (parking strip side) by construction; party walls parallel to house facing; spine at backyard depth >=7m behind rear facade (paired midline may increase it).
- Corner plot = any front-facade corner within 30m of a road-network junction.
- OSM overlap = proper edge crossing or one ring vertex inside the other (closed-ring duplicate last point removed before centroid).
- Severity: critical = geometry in a carriageway/another building; major = missing enclosure or >0.35m enclosure gap / >25deg skew / tight <0.2m; minor = shrunk spine, 10-25deg skew, unexpected side gap, <0.8m clearance; info = documented by-design conditions.
- Spine segments are attributed to both pair members and deduped per house by endpoints before counting; raw recorded segment total includes the shared-spine double attribution.

