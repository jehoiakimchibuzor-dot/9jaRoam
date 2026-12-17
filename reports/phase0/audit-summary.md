# Phase 0 — Sabon Gari Houses + Fences Audit

Deterministic audit of the playable world as built (`createSabonGariCity`) plus the raw OSM footprint scale hypothesis. No game data was changed. Regenerate: `node scripts/audit-houses-fences.mjs`. In-game overlay: load with `?audit-fences`.

## Scope and core finding on premises

- Playable houses: **11482** procedural rectangles from `generateSabonGariHouses` along road centrelines.
- Fence segments recorded by the builder: **90379**.
- Raw OSM footprints in `sabon-gari.json`: **14976** buildings, **1717** roads. These footprints are validated in `SabonGariMap.ts` but **never rendered** by `SabonGariCity` today; the "scaled x1.4" note in `NigerianBuildingFactory` is legacy. The scale hypothesis is therefore tested on the raw OSM set below.

## Houses

- Overlaps: duplicate **0**, nested **0**, partial **0**, attached-tight (no overlap, <0.35m) **0**.
- Minimum neighbour ring distance: **1.2004 m** (generator enforces 1.2 m).
- Minimum ring road clearance: **1.3004 m**; houses below the 1.3 m design clearance: **0**.

## Fences / compounds

- front: built **9783**, dropped by road guard **2336**, shrunk **0**.
- gate: built **9114**, dropped by road guard **2368**, shrunk **0**.
- spine: built **11782**, dropped by road guard **2676**, shrunk **705**.
- party: built **25177**, dropped by road guard **9551**, shrunk **0**.
- chamfer: built **15369**, dropped by road guard **58**, shrunk **0**.
- Houses with any missing segment: **5351** (front 2295, gate 2368, party 4809, spine 2450).
- Dropped (clipped-away) length by kind (m): {"front_segment":31784.96,"gate":11603.2,"party_wall":74705.07,"spine":28087.33}. Houses with a built chamfer corner cut: **8347**.
- Front gap (design 15 m): {"count":9700,"min":15,"p50":15,"p95":15,"max":15,"mean":15}
- Rear gap to spine: {"count":11782,"min":-7.4432,"p50":7,"p95":55.112,"max":153.7019,"mean":15.6997}
- House-to-party side gap: {"count":25177,"min":0,"p50":5,"p95":11.1593,"max":19.1136,"mean":3.268} (design bands 0 m / 5 m)
- Party-wall angle off house axis (deg): {"count":25177,"min":0,"p50":0,"p95":0,"max":0,"mean":0}
- Party-wall length (m): {"count":25177,"min":0.4075,"p50":30.6504,"p95":40,"max":40,"mean":27.4426}
- Spine length minus (plot+1) (m): {"count":11782,"min":-24.5379,"p50":0,"p95":2.8607,"max":5.836,"mean":-3.1578}
- Built fence entering a carriageway: **0**; below the 0.2 m guard: **0**; through another house: **0**; self-intersecting pairs: **0**.
- Corner plots (front corner <30 m from a junction): **3235**, of which with any missing segment: **1975**. The builder drops whole segments that fail clearance instead of cutting corners — that is the expected mechanism behind corner-plot holes.

## Phase 0b — cross-layer overlaps (all building-like layers)

- Named sites: **10** (coolio-resto-lounge, cacid-hotels, royal-park-sabon-gari, chilla-luxury-suites, milton-park-hotel, denco-hotel, gab-hotel-yakasai, central-hotel-kano, gab-hotel-city-road, royal-tropicana); rendered hotel/Coolio footprints: **11** polys from 10 layers. Landmarks: **0**, buyable properties: **0** (none exist in the Sabon tile today — shops/schools/gatehouses are not separate rendered layers; the only named-site buildings are the hotels + Coolio).
- Generated houses overlapping a rendered hotel footprint: **0**. Houses whose bbox touches a hotel compound AABB (conservative upper bound incl. forecourt): **3** — see issues of type house_inside_hotel_compound_bounds; exact footprint overlaps are the critical count above.
- Fence segments running through their **own** house (>0.5 m strict interior): **0**. Through a hotel footprint: **0**.
- Fixture layers (compound tree trunks, street-light poles, house-number plates) are colliders/fixtures, not buildings; plates sit on facades by design. Tree/light placement is road-clearance-checked in the builder but not attributed per house in the record; no building-scale overlap is possible from them.

## Are the roads real OSM?

- Road centrelines are real OpenStreetMap ways (way/ ids preserved in sabon-gari.json, imported from the OSM API for the Sabon Gari bbox). Widths are game-assigned (Google-measured hierarchy in the importer, not OSM width tags), names are OSM names with canonical overrides (e.g. Court Road corridor renamed by geometry), and SabonGariMap adds junction-repair snaps/connectors so the graph is fully driveable. Accurate public wording: "road layout follows real OpenStreetMap centrelines with game-tuned widths and connection repairs"; houses themselves are procedural, not real footprints. (OSM ways 1717, lines after canonical repair 1717, network edges 7440.)

## OSM scale hypothesis (x1.0 vs x1.4 about each centroid)

- x1.0: 117 overlapping pairs (212 buildings involved) of 7707 bbox-candidate pairs.
- x1.4: 17488 overlapping pairs (13071 buildings involved) of 25504 bbox-candidate pairs.
- **Verdict: CONFIRMED on raw OSM data: scaling x1.4 about each centroid creates 17371 additional overlapping pairs vs x1.0 (17488 vs 117).**

## Performance baseline (Phase 4 before-numbers, Node accounting)

- Draw calls approx **7965** (meshes 4255 + instanced 3710), instances **290364**, triangles **8147440**, colliders **278620**, geometry bytes approx **74787104**. Device frame time/memory to be measured in Phase 4.

## Issues by type

| type | severity | count | examples |
|---|---|---|---|
| fence_missing_party_wall | major | 9551 | way/185718357:a:2; way/185718357:a:2; way/185718357:a:4; way/185718357:a:4; way/185718357:a:24; way/185718357:a:24; way/185718357:a:27; way/185718357:a:27 |
| fence_tight_to_carriageway | minor | 4143 | way/185718357:a:2; way/185718357:a:4; way/185718357:a:4; way/185718357:a:27; way/185718357:a:42; way/185718357:a:42; way/185718357:a:47; way/185718357:a:47 |
| fence_enclosure_gap | major | 3034 | way/185718357:a:34; way/185718357:a:34; way/185718357:b:22; way/185718357:b:22; way/185718357:b:23; way/185718357:b:23; way/185718357:b:24; way/185718357:b:24 |
| fence_missing_spine | major | 2676 | way/185718357:a:2; way/185718357:a:4; way/185718357:a:34; way/185718357:a:34; way/185718357:a:39; way/185718357:a:41; way/185718357:a:48; way/185718357:a:61 |
| fence_missing_gate | major | 2368 | way/185718357:a:2; way/185718357:a:4; way/185718357:a:27; way/185718357:a:61; way/185718357:b:1; way/185718357:b:3; way/185718357:b:4; way/185718357:b:5 |
| fence_missing_front_segment | major | 2336 | way/185718357:a:2; way/185718357:a:4; way/185718357:a:61; way/185718357:b:1; way/185718357:b:3; way/185718357:b:4; way/185718357:b:5; way/185718357:b:21 |
| fence_side_gap_unexpected | minor | 2250 | way/185718357:a:24; way/185718357:a:24; way/185718357:a:27; way/185718357:a:29; way/185718357:a:29; way/185718357:a:30; way/185718357:a:37; way/185718357:a:39 |
| fence_spine_shrunk | minor | 705 | way/185718357:a:42; way/185718357:a:47; way/185718357:a:64; way/185718357:b:1; way/185718357:b:27; way/185718357:b:43; way/185718357:b:82; way/185718360:a:79 |
| fence_spine_too_close | major | 357 | way/185718357:a:37; way/185718357:a:49; way/185718360:a:16; way/185718360:a:16; way/185718360:a:18; way/185718360:a:18; way/185718360:a:19; way/185718360:a:53 |
| house_inside_hotel_compound_bounds | info | 3 | way/588295893:b:4 <> royal-tropicana; way/247220365:b:21 <> milton-park-hotel; way/161831976:b:20 <> chilla-luxury-suites |

## 50 worst cases

| # | type | severity | house | other | kind | metric | detail |
|---|---|---|---|---|---|---|---|
| 1 | fence_missing_party_wall | major | way/1168886182:a:16 |  | party | 40 | party wall dropped by road guard |
| 2 | fence_missing_party_wall | major | way/161797409:a:53 |  | party | 40 | party wall dropped by road guard |
| 3 | fence_missing_party_wall | major | way/161797409:b:51 |  | party | 40 | party wall dropped by road guard |
| 4 | fence_missing_party_wall | major | way/161831989:b:16 |  | party | 40 | party wall dropped by road guard |
| 5 | fence_missing_party_wall | major | way/161832021:a:66 |  | party | 40 | party wall dropped by road guard |
| 6 | fence_missing_party_wall | major | way/161832021:b:24 |  | party | 40 | party wall dropped by road guard |
| 7 | fence_missing_party_wall | major | way/185681454:b:26 |  | party | 40 | party wall dropped by road guard |
| 8 | fence_missing_party_wall | major | way/185681458:b:12 |  | party | 40 | party wall dropped by road guard |
| 9 | fence_missing_party_wall | major | way/185681458:b:5 |  | party | 40 | party wall dropped by road guard |
| 10 | fence_missing_party_wall | major | way/185718401:a:24 |  | party | 40 | party wall dropped by road guard |
| 11 | fence_missing_party_wall | major | way/185718499:a:5 |  | party | 40 | party wall dropped by road guard |
| 12 | fence_missing_party_wall | major | way/187713450:b:33 |  | party | 40 | party wall dropped by road guard |
| 13 | fence_missing_party_wall | major | way/187713450:b:9 |  | party | 40 | party wall dropped by road guard |
| 14 | fence_missing_party_wall | major | way/187713469:b:3 |  | party | 40 | party wall dropped by road guard |
| 15 | fence_missing_party_wall | major | way/187713469:b:7 |  | party | 40 | party wall dropped by road guard |
| 16 | fence_missing_party_wall | major | way/187713471:a:7 |  | party | 40 | party wall dropped by road guard |
| 17 | fence_missing_party_wall | major | way/187713475:a:8 |  | party | 40 | party wall dropped by road guard |
| 18 | fence_missing_party_wall | major | way/187828191:a:3 |  | party | 40 | party wall dropped by road guard |
| 19 | fence_missing_party_wall | major | way/187828193:b:5 |  | party | 40 | party wall dropped by road guard |
| 20 | fence_missing_party_wall | major | way/187828635:a:7 |  | party | 40 | party wall dropped by road guard |
| 21 | fence_missing_party_wall | major | way/247082053:b:17 |  | party | 40 | party wall dropped by road guard |
| 22 | fence_missing_party_wall | major | way/247082081:a:0 |  | party | 40 | party wall dropped by road guard |
| 23 | fence_missing_party_wall | major | way/247084398:a:4 |  | party | 40 | party wall dropped by road guard |
| 24 | fence_missing_party_wall | major | way/247104137:a:2 |  | party | 40 | party wall dropped by road guard |
| 25 | fence_missing_party_wall | major | way/247268983:a:8 |  | party | 40 | party wall dropped by road guard |
| 26 | fence_missing_party_wall | major | way/270843028:b:32 |  | party | 40 | party wall dropped by road guard |
| 27 | fence_missing_party_wall | major | way/284691774:a:5 |  | party | 40 | party wall dropped by road guard |
| 28 | fence_missing_party_wall | major | way/289545994:a:5 |  | party | 40 | party wall dropped by road guard |
| 29 | fence_missing_party_wall | major | way/289546362:b:15 |  | party | 40 | party wall dropped by road guard |
| 30 | fence_missing_party_wall | major | way/289547451:b:6 |  | party | 40 | party wall dropped by road guard |
| 31 | fence_missing_party_wall | major | way/291368104:b:4 |  | party | 40 | party wall dropped by road guard |
| 32 | fence_missing_party_wall | major | way/312685833:a:8 |  | party | 40 | party wall dropped by road guard |
| 33 | fence_missing_party_wall | major | way/32039128:b:43 |  | party | 40 | party wall dropped by road guard |
| 34 | fence_missing_party_wall | major | way/560850576:a:4 |  | party | 40 | party wall dropped by road guard |
| 35 | fence_missing_party_wall | major | way/560850588:b:0 |  | party | 40 | party wall dropped by road guard |
| 36 | fence_missing_party_wall | major | way/561671876:b:3 |  | party | 40 | party wall dropped by road guard |
| 37 | fence_missing_party_wall | major | way/588295896:a:11 |  | party | 40 | party wall dropped by road guard |
| 38 | fence_missing_party_wall | major | way/588380909:a:0 |  | party | 40 | party wall dropped by road guard |
| 39 | fence_missing_party_wall | major | way/588849016:b:8 |  | party | 40 | party wall dropped by road guard |
| 40 | fence_missing_party_wall | major | way/588918332:a:0 |  | party | 40 | party wall dropped by road guard |
| 41 | fence_missing_party_wall | major | way/589104775:b:0 |  | party | 40 | party wall dropped by road guard |
| 42 | fence_missing_party_wall | major | way/925044401:b:18 |  | party | 40 | party wall dropped by road guard |
| 43 | fence_missing_party_wall | major | way/161832000:b:7 |  | party | 38.05 | party wall dropped by road guard |
| 44 | fence_missing_party_wall | major | way/588918338:b:13 |  | party | 37.07 | party wall dropped by road guard |
| 45 | fence_missing_party_wall | major | way/247305697:b:1 |  | party | 35.68 | party wall dropped by road guard |
| 46 | fence_missing_party_wall | major | way/161797421:b:7 |  | party | 35 | party wall dropped by road guard |
| 47 | fence_missing_party_wall | major | way/588263904:b:20 |  | party | 35 | party wall dropped by road guard |
| 48 | fence_missing_party_wall | major | way/589103792:a:4 |  | party | 35 | party wall dropped by road guard |
| 49 | fence_missing_party_wall | major | way/270843026:b:40 |  | party | 34.15 | party wall dropped by road guard |
| 50 | fence_missing_party_wall | major | way/161832021:a:37 |  | party | 33.21 | party wall dropped by road guard |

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

