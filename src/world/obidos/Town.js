import { Group, Mesh, Vector3, Color } from '../../engine/index.js';
import { MeshKit } from './MeshKit.js';
import { OSM, pointInPolygon, polygonArea, SegmentIndex } from './Geo.js';
import { orientedBox } from './Walls.js';
import { mulberry32 } from '../../util/Noise.js';
import { ORNELAS_MARKERS, SANTA_MARIA_CHAPEL as CH, santaMariaTravessa, cadeiaLane } from '../TerrainData.js';

// distance from ( x, z ) to the segment a-b
const segDist = ( x, z, a, b ) => {

	const dx = b[ 0 ] - a[ 0 ], dz = b[ 1 ] - a[ 1 ], l2 = dx * dx + dz * dz;
	const t = l2 > 0 ? Math.max( 0, Math.min( 1, ( ( x - a[ 0 ] ) * dx + ( z - a[ 1 ] ) * dz ) / l2 ) ) : 0;
	return Math.hypot( x - a[ 0 ] - dx * t, z - a[ 1 ] - dz * t );

};

// The houses of Óbidos (and the suburbs round the walls) from the OpenStreetMap footprints:
// whitewashed walls with a painted base band and window / door surrounds (blue, yellow or ochre),
// terracotta canudo-tile roofs, chimneys. Every footprint gets one gable roof: its ridge runs along
// the footprint's oriented box, through its middle, at a 24° pitch (capped, so wide buildings get a
// flat-topped ridge); the walls rise to the roof planes, so they end in gables where they cross the
// ridge. Churches and chapels stand taller with fewer, higher openings.
//
// Colliders: a thin solid box along every wall edge.
const smoothstep01 = ( a, b, x ) => {

	const t = Math.min( 1, Math.max( 0, ( x - a ) / ( b - a ) ) );
	return t * t * ( 3 - 2 * t );

};
// smooth value noise 0..1 (for tones baked into the vertices of a few worn surfaces)
const hash2 = ( i, j ) => {

	const v = Math.sin( i * 127.1 + j * 311.7 ) * 43758.5453;
	return v - Math.floor( v );

};
const valueNoise2 = ( x, y ) => {

	const i = Math.floor( x ), j = Math.floor( y ), u = x - i, v = y - j, su = u * u * ( 3 - 2 * u ), sv = v * v * ( 3 - 2 * v );
	return ( hash2( i, j ) * ( 1 - su ) + hash2( i + 1, j ) * su ) * ( 1 - sv ) + ( hash2( i, j + 1 ) * ( 1 - su ) + hash2( i + 1, j + 1 ) * su ) * sv;

};
const PITCH = 0.45; // rise per metre (~24°)
const MAX_RISE = 3.0;
const STOREY = 3.0;
const SKIP = new Set( [ 'roof', 'static_caravan', 'transformer_tower' ] );
const SKIP_MAN_MADE = new Set( [ 'bridge', 'water_tap', 'storage_tank', 'windmill' ] );
// the Oratório inside Porta da Vila (the gate tower is open to the sky in the game), and the Passo da Porta
// da Vila, built as a portal on the tower's face (Walls._passoPortal); the Chafariz Novo below Porta Este, a
// fountain, not a house (Walls._portaEste); the Oratório da Nossa Senhora da Graça, inside the tower by
// Porta do Vale (Walls builds the tower)
// (and the bell tower of the Igreja de Santa Maria: Walls._santaMariaChurch builds it, photo references/...-1350-)
const SKIP_ID = new Set( [ 1276312776, 1276312777, 475653566, 1276297062, 1424561581 ] );
// streets passing under a building (OSM building_passage) built as such: the building split along the
// passage into its two wings, and over the passage the body joining them, arched on both sides. By the
// building's id: the passage's street, its half width (Rua Padre António Almeida, between the two wings of
// the house it runs under, on its way to the Calçada da Misericórdia; the Travessa Arco da Cadeia, under the
// big house beside the Igreja da Misericórdia)
// Optional: spring, the arch's springing over the street (2.5 m); point, a pointed arch of two arcs, their radius
// this times the half width; ring, a ring of bare voussoirs round each face's arch and down its jambs; front, the
// method that dresses a face; shift, the passage moved across from the street's line. The Arco da Cadeia as the photo shows it (references/...-1336-75eb9309-...): low and
// a little pointed, its ring of worn brown stone, the vault following the travessa down to the east. levels,
// the terrain's record of the street's level at each end (TerrainData.cadeia); springEast, the vault's springing
// over the east end's street; east, that face a thick wall with its own smaller round arch (half its half width,
// at across from the middle, springing spring over the street, depth thick); eastStair, the method that builds
// what stands before that face. The Arco da Cadeia's east face as the photos from below show it (references/
// ...-1357-471bd24d-... and one from just past it): round, from the wing's wall on the right (looking up) to
// behind the outside stair on the left, which hides its left half from further down. court: no vault all the way,
// the body over the passage only from s0 to the west face, open between it and the east wall; its fit, the method
// that furnishes that space (the night photo from under the west arch, references/...-dentrodoarcodacadeia); left,
// how far the left wing's wall stands back from the passage's side along that space
const PASSAGES = { 299064346: { street: 1177937020, half: 1.3 },
	299069498: { street: 1177937022, half: 1.75, shift: - 0.4, spring: 1.55, point: 1.25, ring: [ 1.05, 0.74, 0.5 ], front: '_cadeiaFront',
		levels: 'cadeia', springEast: 2.4, east: { half: 1.2, at: 0.3, spring: 2.6, depth: 0.6 }, eastStair: '_cadeiaEastStair',
		court: { s0: 2.4, fit: '_cadeiaCourt', left: 1.3, right: 0.9 } } };
// the Auditório (Casa da Música) without its south wing, where the steps by Porta da Vila are built (its
// terrace along Rua Direita: Walls._casaDaMusicaTerrace)
const OUTLINE = { 298902328: [ [ - 64.4, 195.6 ], [ - 68.3, 195.2 ], [ - 76.8, 197.3 ], [ - 75, 206.1 ], [ - 72, 214 ], [ - 70.5, 214.5 ], [ - 60.2, 214.5 ], [ - 64.4, 195.6 ] ],
	// the tall house in the curtain's corner near the top of Rua Dom João de Ornelas (photo references/...-img-4383):
	// outside the walls, its front on the street where OSM has it, its back against the curtain's outer faces
	299072134: [ [ - 35.3, 225.4 ], [ - 38.7, 223.96 ], [ - 39.83, 225.62 ], [ - 45.6, 226.35 ], [ - 45.6, 236.6 ], [ - 39.5, 239 ], [ - 38.2, 234.7 ], [ - 35.3, 225.4 ] ],
	// the Igreja da Misericórdia: its front to the Largo from the stone corner over the stair's lower steps (the
	// black-footed wall beside them is its own), the portal in the middle of it (photos references/...-1512-, -1526-)
	299064033: [ [ 28.24, - 8.8 ], [ 27.1, 2.3 ], [ 41.7, 7 ], [ 53.7, 10.9 ], [ 55.7, 4.8 ], [ 57, 0.6 ], [ 34.7, - 5.6 ], [ 28.24, - 8.8 ] ],
	// the Telheiro on Praça de Santa Maria's north side: its front set back behind its porch (TELHEIRO)
	298877060: [ [ - 10.7, - 77.2 ], [ - 10.44, - 60.88 ], [ 5.86, - 58.78 ], [ 6.5, - 65.7 ], [ - 0.2, - 66.1 ], [ - 0.2, - 76.8 ], [ - 10.7, - 77.2 ] ] };
// footprints built as several houses (each its own id for the tables below): behind Praça de Santa Maria's
// terrace (photo references/...-1113-814e8453-...), OSM's one big block is, from the north, a low annex with a
// Gothic doorway in its front (a), the house behind it up the slope (b), and the tall house of three storeys (c)
const PARTS = {
	// the Livraria de São Tiago (photo references/...-1707-a1982be4-...): the nave as wide as its gabled front
	// (Walls._saoTiagoChurch dresses it), the bell tower east of it in Walls, the rest behind lower
	298856006: [
		{ id: '298856006n', pts: [ [ - 20.2, - 169 ], [ - 8.07, - 171.57 ], [ - 11.59, - 188.2 ], [ - 23.72, - 185.63 ] ] },
		{ id: '298856006r', pts: [ [ - 23.72, - 185.63 ], [ - 11.59, - 188.2 ], [ - 9.6, - 190.2 ], [ - 12.7, - 189.8 ], [ - 14, - 199 ], [ - 21.3, - 197.9 ], [ - 20, - 188 ], [ - 23, - 187.3 ] ] },
		{ id: '298856006e', pts: [ [ - 9.21, - 176.95 ], [ - 3.84, - 178.08 ], [ - 3.8, - 179.1 ], [ - 7.8, - 178.5 ], [ - 9.6, - 190.2 ], [ - 11.59, - 188.2 ] ] } ],
	299063419: [
	// (the annex shallow, so its roof runs along the front and falls toward it)
	{ id: '299063419a', pts: [ [ - 14.2, - 37.3 ], [ - 18.3, - 37.6 ], [ - 18.45, - 44.5 ], [ - 14.15, - 44.5 ] ] },
	// (behind it, low, in two narrow ranges whose roofs run north-south: one broad roof's gable would show over it)
	{ id: '299063419b', pts: [ [ - 18.3, - 37.6 ], [ - 20.3, - 37.8 ], [ - 20.9, - 32.6 ], [ - 24.2, - 33.2 ], [ - 24.2, - 44.75 ], [ - 20.55, - 44.5 ], [ - 18.45, - 44.5 ] ] },
	{ id: '299063419d', pts: [ [ - 24.2, - 33.2 ], [ - 30.4, - 34.4 ], [ - 27.9, - 45 ], [ - 24.2, - 44.75 ] ] },
	// (the tall house three bays long, as the photo from the north corner shows it, -1151-; the house past it set back)
	{ id: '299063419c', pts: [ [ - 14.15, - 44.5 ], [ - 20.55, - 44.5 ], [ - 27.9, - 45 ], [ - 29, - 45.1 ], [ - 27.85, - 53.05 ], [ - 14.12, - 53.05 ] ] },
	{ id: '299063419e', pts: [ [ - 15.1, - 53.05 ], [ - 27.85, - 53.05 ], [ - 27, - 58.5 ], [ - 21.5, - 58.1 ], [ - 21.2, - 59.9 ], [ - 15.1, - 59.45 ] ] } ],
	// the Igreja de Santa Maria (photo references/...-1350-4c6b5633-...): the nave as wide as its front, gabled to the
	// square (Walls._santaMariaChurch dresses that front); the lower north aisle, its front set back; the south side
	// past the tower; the apse
	147555812: [
		{ id: '147555812n', pts: [ [ 19.2, - 40.1 ], [ 19.2, - 47.2 ], [ 48.6, - 47.2 ], [ 48.6, - 40.1 ] ] },
		{ id: '147555812a', pts: [ [ 22.9, - 47.2 ], [ 22.9, - 51.8 ], [ 48.6, - 51.8 ], [ 48.6, - 47.2 ] ] },
		{ id: '147555812s', pts: [ [ 28.4, - 40.1 ], [ 28.4, - 34.6 ], [ 36.1, - 34.6 ], [ 36.1, - 30.4 ], [ 43.4, - 30.4 ], [ 47.4, - 30.3 ], [ 47.4, - 34.8 ], [ 48.7, - 34.8 ], [ 48.7, - 40.1 ] ] },
		{ id: '147555812e', pts: [ [ 48.6, - 47.6 ], [ 50.5, - 47.6 ], [ 50.5, - 38.6 ], [ 48.7, - 38.6 ], [ 48.7, - 40.1 ], [ 48.6, - 40.1 ] ] },
		// and the chapel before the bell tower, not in OSM (photo references/...-2003-): from the tower's foot out
		// toward the square
		{ id: '147555812c', pts: [ [ CH.x, CH.z0 ], [ CH.x, CH.z1 ], [ 23.2, CH.z1 ], [ 23.2, CH.z0 ] ] } ],
	// the Igreja de São Pedro: the nave gabled to the Largo (Walls._saoPedroChurch dresses that front and the
	// south flank, and builds the bell tower over the front's south corner), the lower annexes north and east
	298904918: [
		{ id: '298904918n', pts: [ [ - 4.5, 71.9 ], [ - 3.9, 89 ], [ 29.4, 89 ], [ 29.4, 73.6 ], [ 23.8, 73.6 ], [ 23.8, 72 ], [ 9.5, 72 ] ] },
		{ id: '298904918a', pts: [ [ 9.5, 67.5 ], [ 23.8, 67.4 ], [ 23.8, 72 ], [ 9.5, 72 ] ] },
		{ id: '298904918e', pts: [ [ 29.4, 73.6 ], [ 34.2, 73.6 ], [ 34.2, 82.8 ], [ 29.4, 82.8 ] ] } ] };
// the Telheiro's porch (photo references/...-1151-3b65f969-...): the house's front set back from OSM's line
// (wall: west to east) behind a porch depth deep, its floor level with the lane's top
const TELHEIRO = { wall: [ [ - 10.44, - 60.88 ], [ 5.86, - 58.78 ] ], depth: 2.2, floor: 59.2 };
// the ridge's direction (x, z) where the footprint's box would turn it the other way: the annex's along its front
// (and the house before the Torre Albarrã: its eave along its front to the square, photo references/...-1636-a8f2c683-...)
const RIDGE = { 298877313: [ 0.13, 0.99 ], '298856006n': [ 0.207, 0.978 ], '299063419a': [ 0, 1 ], '299063419c': [ 0, 1 ], '147555812n': [ 1, 0 ], '147555812c': [ 1, 0 ], '147555812a': [ 1, 0 ], '147555812s': [ 1, 0 ], '298904918n': [ 1, 0 ], '298904918a': [ 1, 0 ], '298904918e': [ 1, 0 ], 299062991: [ 0.976, 0.218 ],
	// the Biblioteca: its eave along its front to the Largo São João de Deus (photo references/...-1505-...)
	298904967: [ 0, 1 ] };
// (and these keep that outline: the walls' clear lines would push their street corners in behind the curtain)
const KEEP_OUTLINE = new Set( [ 299072134, 299064033, '298856006n', '298856006r', '298856006e', '298904918n', '298904918a', '298904918e' ] );
// (and these keep their corners on OSM's street lines too: the Misericórdia's on the old Praça line by the stair)
const KEEP_STREET_CORNERS = new Set( [ 299064033, '298856006n' ] );
// as in the photos: the Casa da Música is white with strong blue trim, two storeys
const PAINT = { 298902328: [ 0.08, 0.2, 0.72 ],
	// (photo references/...-1636-a8f2c683-...): that house, white over a blue foot; São Tiago plain white (its black
	// foot along the steps: Walls._saoTiagoChurch)
	298877313: [ 0.14, 0.3, 0.78 ], '298856006n': [ 0.9, 0.89, 0.86 ], '298856006r': [ 0.9, 0.89, 0.86 ], '298856006e': [ 0.9, 0.89, 0.86 ],
	// the house on the left going up Travessa do Beneficiado: yellow (photo references/...-ruaperpendiculara)
	299068737: [ 0.86, 0.64, 0.17 ],
	// the house on the right going up the Calçada da Misericórdia: a charcoal foot (photo
	// references/...-whatsapp-image-2026-10-21-at-10-05-24)
	299064166: [ 0.27, 0.27, 0.28 ],
	// the Museu Municipal, along the way down from Praça de Santa Maria to the steps: a red foot (photo
	// references/...-814e8453-...)
	299063768: [ 0.62, 0.13, 0.1 ],
	// the Igreja da Misericórdia, along the stair up from its Largo: a black foot (photo references/...-2241-...)
	299064033: [ 0.03, 0.03, 0.03 ],
	// down Rua Porta do Vale from the tower by the gate (photo references/...-img-4397): on the right, between
	// it and Rua da Porta da Senhora da Graça, red; on the left a yellow foot, then blue
	299086795: [ 0.62, 0.13, 0.1 ],
	299135575: [ 0.86, 0.64, 0.17 ],
	299135581: [ 0.13, 0.27, 0.58 ],
	// the first house going up Rua Dom João de Ornelas: an orange foot and surrounds (photo references/...-img-4391)
	299088484: [ 0.86, 0.55, 0.17 ],
	// down to the fork (photo references/...-img-4390): a low house with a blue foot; the long one, a yellow foot
	299088432: [ 0.13, 0.24, 0.6 ],
	299088405: [ 0.88, 0.66, 0.2 ],
	// down the Travessa Arco da Cadeia from the arch, on the left looking up (photo references/...-1357-471bd24d-...): a black foot
	299069527: [ 0.05, 0.05, 0.06 ],
	// up the Travessa Arco da Cadeia from the arch, on the right going up: the small house by the arch ochre, the
	// next one blue (photo references/...-1336-...; their fronts Town._cadeiaLeftFront)
	299083837: [ 0.84, 0.6, 0.2 ], 299083836: [ 0.1, 0.27, 0.78 ],
	// and across from them the house with the white door: plain white, no painted foot
	299069452: [ 0.9, 0.89, 0.86 ],
	// behind Praça de Santa Maria's terrace (photo references/...-1113-...): window surrounds of grey stone
	299063325: [ 0.7, 0.66, 0.58 ], '299063419a': [ 0.93, 0.92, 0.89 ], '299063419b': [ 0.7, 0.66, 0.58 ], '299063419d': [ 0.7, 0.66, 0.58 ], '299063419e': [ 0.7, 0.66, 0.58 ], 298877060: [ 0.88, 0.66, 0.2 ], '147555812n': [ 0.82, 0.72, 0.55 ], '147555812a': [ 0.82, 0.72, 0.55 ], '147555812s': [ 0.82, 0.72, 0.55 ], '147555812e': [ 0.82, 0.72, 0.55 ], '147555812c': [ 0.6, 0.58, 0.53 ], '299063419c': [ 0.7, 0.66, 0.58 ],
	// São Pedro's black painted bands and foot (Walls._saoPedroChurch carries them up the front)
	'298904918n': [ 0.05, 0.05, 0.05 ], '298904918a': [ 0.05, 0.05, 0.05 ], '298904918e': [ 0.05, 0.05, 0.05 ],
	// the Capela de São Martinho across the Largo: a foot of grey stone
	299062991: [ 0.7, 0.66, 0.58 ],
	// round the Largo São João de Deus behind it (photo references/...-1505-...): the houses along its north side
	// white over a blue foot; the Biblioteca at its end, surrounds of grey stone
	298904960: [ 0.13, 0.3, 0.8 ], 299068783: [ 0.13, 0.3, 0.8 ], 298904967: [ 0.72, 0.7, 0.64 ] };
// where a street passes under a house (PASSAGES), a wing's own paint, by a point in it: the Arco da Cadeia's
// wing along the outside stair below it, a dark foot (photo from under the arch, references/...-1357-... below)
const WING_PAINT = { 299069498: [ [ [ 59.79, - 6.83 ], [ 0.16, 0.16, 0.17 ] ], [ [ 54.24, - 8.49 ], [ 0.16, 0.16, 0.17 ] ],
	// (its left wing, in three along the court between the arches, blue as the photo from below shows it)
	[ [ 54.78, - 16.27 ], [ 0.13, 0.27, 0.7 ] ], [ [ 62.29, - 13.41 ], [ 0.13, 0.27, 0.7 ] ], [ [ 57.2, - 16.63 ], [ 0.13, 0.27, 0.7 ] ] ] };
// the eave itself, for houses the footprint's size and slope would make too tall: going up Rua Dom João de
// Ornelas, the long footprint holding the blue house and the white one beyond it, two low storeys, then a
// lower one (photo references/...-img-4391; the street fronts: Town._ornelasFronts)
const EAVE = { 299088554: 43.2, 299088587: 43.5,
	// the house before the Torre Albarrã, two storeys to the square below São Tiago, and the church, its front's
	// gable starting a little under the tower's top (photo references/...-1636-a8f2c683-...)
	298877313: 71.3, '298856006n': 77.8, '298856006r': 77.0, '298856006e': 75.5,
	// the stone house-tower on the Largo da Misericórdia: three storeys over the Largo (photo references/...-1912-3408fb6f-...)
	299064346: 57.8,
	// the Igreja da Misericórdia: its front's gable over the big barred window (photo references/...-1526-)
	299064033: 61.0,
	// and the other way, down to the fork: the two-storey house, and the long low one past it behind the green
	// gate (photo references/...-img-4390)
	299088474: 40.6, 299088405: 39.2,
	// further up, the long cream front with the iron balconies (the Josefa d'Óbidos hotel and the two footprints
	// below it, one front in the photo references/...-img-4384): two tall storeys, stepping up with the street
	299090456: 50.0, 299090857: 50.6, 298848393: 51.8,
	// near the top, the tall house in the curtain's corner (photo references/...-img-4383): its ground behind the
	// curtain is far higher than its street's
	299072134: 57.6,
	// behind Praça de Santa Maria's terrace (photo references/...-1113-...; the LiDAR's roofs raise the ground
	// under them): two low storeys; the annex, one, and the house behind it low enough to stay behind it; the tall
	// house, three
	299063325: 65.3, '299063419a': 62.6, '299063419b': 62.8, '299063419d': 63.6, '299063419c': 67.8, '299063419e': 65.4,
	// the Telheiro: two storeys over its porch's floor (TELHEIRO)
	298877060: 65.6,
	// the Igreja de Santa Maria (photo references/...-1350-): its front's cornice ten metres over the square, the
	// aisles lower
	'147555812n': 65.5, '147555812a': 63.1, '147555812s': 63.1, '147555812e': 63.4, '147555812c': CH.eave,
	// São Pedro: the nave's eave nine metres over the Largo, the annexes lower
	// (the north annex low: its west end to the Largo one storey, photo references/...-1512-...)
	'298904918n': 61.6, '298904918a': 56.6, '298904918e': 57.5,
	// the Biblioteca, two storeys over its lower door's steps (photo references/...-1505-...)
	298904967: 57.1,
	// the Capela de São Martinho across the Largo (photo references/...-1258-...): its cornice seven metres over it,
	// gabled to it
	299062991: 60.2,
	// and the ones behind them, on the lane up to Rua Dom Antão Moniz and on that street: only sky shows over the
	// white house's roof in the photo
	299065370: 66.4, 299065511: 70.0, 299065556: 71.5 }; // (the first still a storey over its upper lane)
// houses of bare stone, not whitewashed (the part of the footprint holding the point): on the Largo da
// Misericórdia, the medieval house-tower facing it (photo references/...-1912-3408fb6f-...)
const STONE_HOUSES = { 299064346: [ 23, 12 ] };
// fronts with no painted doors or windows (Walls builds what is on them): the Igreja da Misericórdia's front to its
// Largo, the baroque portal (photo references/...-1512-...), by a point on that front
const BLANK_FRONTS = { 299064033: [ [ 27.3, 0.3 ], [ 27.7, - 2.3 ], [ 27.95, - 5.0 ], [ 28.15, - 7.8 ] ], // (along it: its roof's crease splits it)
	// and São Tiago's front to its square, its door, niche and windows (Walls._saoTiagoChurch)
	'298856006n': [ [ - 17.27, - 169.62 ], [ - 11.39, - 170.86 ] ],
	// and the Igreja de Santa Maria's front and its north aisle's (Walls._santaMariaChurch)
	'147555812n': [ [ 19.2, - 41 ], [ 19.2, - 46.3 ] ], '147555812a': [ [ 22.9, - 49.5 ] ], '147555812c': [ [ CH.x, ( CH.z0 + CH.z1 ) / 2 ], [ ( CH.x + 23.2 ) / 2, CH.z1 ] ], // (its side too: plain)
	// (and the south aisle's side past the tower: plain, no doors)
	'147555812s': [ [ 32.2, - 34.6 ], [ 39.8, - 30.4 ], [ 45.4, - 30.35 ] ], // (and along the alley up from the patio: plain, photo references/...-2132-...)
	// and the Museu Municipal's side down the lane south of Praça de Santa Maria (Town._santaMariaFronts)
	299063768: [ [ - 6, - 23.33 ], [ - 11, - 24.24 ], [ 0, - 22.24 ], [ 2.5, - 21.78 ], [ 5, - 21.3 ], [ 8, - 20.77 ] ],
	// and the fronts along the outside stair just below the Arco da Cadeia, plain but for its door (Town._cadeiaEastStair)
	299069498: [ [ 60.42, - 8.09 ], [ 55.3, - 10.59 ], [ 58.63, - 9.43 ], [ 60.68, - 13.54 ], [ 57.26, - 14.52 ], [ 57.84, - 15.69 ] ], 299069527: [ [ 65.24, - 5.89 ] ], // (and the walls of the court between the arches)
	// and the fronts up the Travessa Arco da Cadeia from the arch on the right (Town._cadeiaLeftFront)
	299083837: [ [ 52.3, - 17.95 ] ], 299083836: [ [ 47.7, - 20.4 ] ],
	// and the white-doored house's front along it, plain but for its door and the window over the stair
	// (Town._cadeiaStair)
	299069452: [ [ 44.5, - 14.05 ] ],
	// and São Pedro's front to the Largo and its south flank (Walls._saoPedroChurch: portal, janelão, tall windows)
	'298904918n': [ [ - 4.3, 75 ], [ - 4.1, 84 ], [ 10, 89 ], [ 20, 89 ], [ 2.5, 71.95 ] ], // (and its north side door, photo -1512-)
	// and the Capela de São Martinho's gabled front to it, the Gothic portal (both halves: the ridge splits it)
	299062991: [ [ - 13.825, 78.1 ], [ - 14.675, 81.9 ], [ - 18.25, 75.1 ] ],
	// round the Largo São João de Deus (photo references/...-1505-...): São Pedro's annex's wall to it, the Biblioteca's front
	'298904918a': [ [ 16.6, 67.45 ], [ 9.5, 69.75 ] ], 298904967: [ [ 26.9, 65.3 ] ] }; // (and the north flank, up the Travessa: no door, photo -1450-)
const STOREYS = { 298902328: 2, 298856964: 2, // (the GNR's post: two storeys over the house before the tower, photo references/...-1636-)
	// Casa da Picva, outside Porta Este: one storey (photos references/...-img-4392, -inicio-de-rua-...)
	299088208: 1,
	// the houses either side of the top of Rua Porta do Vale: one storey (photo references/...-img-4397)
	299086795: 1, 299135575: 1, 299135581: 1,
	// behind the garden wall across the lane from Porta do Vale's block: only trees show over it (photo
	// references/...-img-4410)
	299083844: 1 };

// trim paints: Óbidos blue and yellow, some ochre red, a few grey
const TRIMS = [
	[ 0.45, [ 0.13, 0.27, 0.58 ] ],
	[ 0.3, [ 0.86, 0.64, 0.17 ] ],
	[ 0.1, [ 0.58, 0.26, 0.16 ] ],
	[ 0.08, [ 0.42, 0.44, 0.44 ] ],
	[ 0.07, [ 0.93, 0.92, 0.89 ] ], // no colour: all white
];
const srgbToLinear = ( c ) => c.map( ( v ) => ( v <= 0.04045 ? v / 12.92 : ( ( v + 0.055 ) / 1.055 ) ** 2.4 ) );

export class Town {

	constructor( { scene, terrain, colliders, materials, walls = null, bounds = 1000 } ) {

		this.terrain = terrain;
		this.colliders = colliders;
		this.wallsRef = walls;
		this.group = new Group();
		this.group.name = 'Town';
		this.walls = new MeshKit();
		this.stoneWalls = new MeshKit(); // (STONE_HOUSES)
		this.roofs = new MeshKit();
		this.lights = []; // lamp positions for the night (LocalLights)
		this.buildings = [];
		const rand = mulberry32( 1415 );

		// street clearance: footprint corners closer than this to a street's centre line are pushed back
		// (the OSM outlines and centre lines are a metre or so apart in the narrow lanes)
		const CLEAR = { pedestrian: 1.5, residential: 2.2, living_street: 1.8, service: 1.6, unclassified: 2.4, tertiary: 3, secondary: 3.2, primary: 3.6, footway: 0.8, steps: 0.9, path: 0.6 };
		const streetLines = OSM.streets.filter( ( st ) => CLEAR[ st.highway ] && ! st.tunnel ).map( ( st ) => ( { pts: st.pts, clear: CLEAR[ st.highway ] } ) );
		const streetIndex = new SegmentIndex( streetLines, 16 );
		// what the walls build in the town (the steps by Porta da Vila): houses are pushed back to the left of
		// these lines (away from the walls), even from the wrong side
		const clearIndex = new SegmentIndex( walls?.clearLines || [], 16 );

		// footprints, cleaned, with a grid for "is this point inside another building" queries
		const list = [];
		this.passages = [];
		for ( const b0 of OSM.buildings ) for ( let poly of this._pieces( b0 ) ) {

			const polyIn = poly, b = poly.part ? { ...b0, id: poly.part } : b0;
			if ( SKIP.has( b.building ) || SKIP_MAN_MADE.has( b.man_made ) || SKIP_ID.has( b.id ) ) continue;
			poly = cleanPolygon( poly );
			if ( poly.length < 3 ) continue;
			poly = poly.map( ( q ) => {

				const near = KEEP_STREET_CORNERS.has( b.id ) ? null : streetIndex.nearest( q[ 0 ], q[ 1 ], 3.6 );
				if ( ! near || near.d >= near.seg.line.clear ) return q;
				const { a, b: e } = near.seg;
				const px = a[ 0 ] + ( e[ 0 ] - a[ 0 ] ) * near.t, pz = a[ 1 ] + ( e[ 1 ] - a[ 1 ] ) * near.t;
				let dx = q[ 0 ] - px, dz = q[ 1 ] - pz;
				const d = Math.hypot( dx, dz );
				if ( d < 1e-3 ) return q; // on the centre line: a passage, leave it
				dx /= d; dz /= d;
				return [ px + dx * near.seg.line.clear, pz + dz * near.seg.line.clear ];

			} ).map( ( q ) => {

				const near = KEEP_OUTLINE.has( b.id ) ? null : clearIndex.nearest( q[ 0 ], q[ 1 ], 6 );
				if ( ! near ) return q;
				const { a, b: e } = near.seg, clear = near.seg.line.clear;
				const L = Math.hypot( e[ 0 ] - a[ 0 ], e[ 1 ] - a[ 1 ] ) || 1;
				const nx = - ( e[ 1 ] - a[ 1 ] ) / L, nz = ( e[ 0 ] - a[ 0 ] ) / L;
				const px = a[ 0 ] + ( e[ 0 ] - a[ 0 ] ) * near.t, pz = a[ 1 ] + ( e[ 1 ] - a[ 1 ] ) * near.t;
				const side = ( q[ 0 ] - px ) * nx + ( q[ 1 ] - pz ) * nz;
				// round the outside of a bend: beyond a segment's end, push out from the bend itself
				if ( side > 0 && ( near.t <= 0 || near.t >= 1 ) ) return near.d >= clear ? q : [ px + ( q[ 0 ] - px ) / near.d * clear, pz + ( q[ 1 ] - pz ) / near.d * clear ];
				if ( side >= clear ) return q;
				return [ px + nx * clear, pz + nz * clear ];

			} );
			poly = cleanPolygon( poly );
			if ( poly.length < 3 ) continue;
			const area = polygonArea( poly );
			if ( Math.abs( area ) < 6 ) continue;
			if ( area < 0 ) poly = poly.reverse();
			const cx = poly.reduce( ( a, q ) => a + q[ 0 ], 0 ) / poly.length, cz = poly.reduce( ( a, q ) => a + q[ 1 ], 0 ) / poly.length;
			if ( Math.abs( cx ) > bounds || Math.abs( cz ) > bounds ) continue;
			const wing = ( WING_PAINT[ b.id ] || [] ).find( ( [ q ] ) => pointInPolygon( q[ 0 ], q[ 1 ], poly ) );
			list.push( { b, poly, area: Math.abs( area ), cx, cz, paint: wing && wing[ 1 ], ownRand: polyIn.ownSeed && mulberry32( polyIn.ownSeed ) } );

		}

		this.grid = new Map();
		const key = ( x, z ) => Math.floor( x / 20 ) * 73856093 ^ Math.floor( z / 20 ) * 19349663;
		for ( const f of list ) {

			let x0 = Infinity, x1 = - Infinity, z0 = Infinity, z1 = - Infinity;
			for ( const [ x, z ] of f.poly ) {

				x0 = Math.min( x0, x ); x1 = Math.max( x1, x ); z0 = Math.min( z0, z ); z1 = Math.max( z1, z );

			}

			f.bbox = [ x0, z0, x1, z1 ];
			for ( let gz = Math.floor( z0 / 20 ); gz <= Math.floor( z1 / 20 ); gz ++ ) for ( let gx = Math.floor( x0 / 20 ); gx <= Math.floor( x1 / 20 ); gx ++ ) {

				const k = gx * 73856093 ^ gz * 19349663;
				let c = this.grid.get( k );
				if ( ! c ) this.grid.set( k, c = [] );
				c.push( f );

			}

		}

		this._inOther = ( x, z, self ) => {

			for ( const f of this.grid.get( key( x, z ) ) || [] ) {

				if ( f === self ) continue;
				const [ x0, z0, x1, z1 ] = f.bbox;
				if ( x < x0 || x > x1 || z < z0 || z > z1 ) continue;
				if ( pointInPolygon( x, z, f.poly ) ) return true;

			}

			return false;

		};

		// street segments binned for the passage test
		this.streetSegs = new Map();
		for ( const st of OSM.streets ) {

			if ( ! /pedestrian|footway|steps|residential|living_street|path|service/.test( st.highway ) ) continue;
			for ( let i = 0; i + 1 < st.pts.length; i ++ ) {

				const a = st.pts[ i ], b = st.pts[ i + 1 ];
				for ( let gz = Math.floor( Math.min( a[ 1 ], b[ 1 ] ) / 20 ); gz <= Math.floor( Math.max( a[ 1 ], b[ 1 ] ) / 20 ); gz ++ ) for ( let gx = Math.floor( Math.min( a[ 0 ], b[ 0 ] ) / 20 ); gx <= Math.floor( Math.max( a[ 0 ], b[ 0 ] ) / 20 ); gx ++ ) {

					const k = gx * 73856093 ^ gz * 19349663;
					let c = this.streetSegs.get( k );
					if ( ! c ) this.streetSegs.set( k, c = [] );
					c.push( [ a, b ] );

				}

			}

		}

		for ( const f of list ) this._building( f, f.ownRand || rand );
		for ( const p of this.passages ) this._passageBody( p, rand );
		this._smTravessaWall();
		this._smPatioWall();
		this._slabPath( [ [ - 58.5, 236.4 ], [ - 58.7, 241.1 ], [ - 56.6, 246.5 ], [ - 54.6, 261 ] ] );
		// down the middle of Rua Direita from the junction below São Tiago, longer slabs (photo references/...-1614-9ff7a690-...)
		this._slabPath( [ [ - 12.65, - 148.6 ], [ - 12.2, - 140.4 ], [ - 11.0, - 117.6 ] ], 0.85, 0.04, [ 0.9, 0.6 ] );
		// and on over the square to the castle's gate, past the church's steps and its tower (photo references/...-1707-)
		this._slabPath( [ [ - 12.65, - 148.6 ], [ - 12.9, - 154.6 ], [ - 11.5, - 158.7 ], [ - 10.1, - 161.9 ], [ - 8.4, - 164.5 ], [ - 6.2, - 166.7 ], [ - 3.6, - 168.6 ], [ - 0.5, - 170.0 ], [ 1.5, - 170.6 ] ], 0.85, 0.04, [ 0.9, 0.6 ] );
		// a narrower one through Porta do Vale's hall and out of it (photo references/...-img-4407)
		if ( walls?.valePath ) this._slabPath( walls.valePath, 0.62, 0.03 );
		// the line of pale stones between Rua Dom João de Ornelas' setts and the worn strip by the curtain
		if ( terrain.ornelasEast ) this._stoneLine( terrain.ornelasEast.guide );
		// the Passo da Porta da Vila's dressed stone (Walls._passoPortal): smooth, pale cream
		if ( walls?.passo ) {

			this.walls.color = srgbToLinear( [ 0.93, 0.88, 0.76 ] );
			for ( const b of walls.passo ) {

				this.walls.vdata = [ b.sx, 1, 0.37, 0 ]; // no windows
				this.walls.box( b.x, b.y, b.z, b.sx, b.sy, b.sz, b.yaw, 'bottom' );

			}

		}

		if ( walls?.casaTerrace ) for ( const pts of walls.casaTerrace.lines ) this._parapet( { ...walls.casaTerrace, pts }, PAINT[ 298902328 ] );
		this._ornelasFronts( list );
		this._ornelasGardenWall( list );
		this._ornelasFork( list );
		this._santaMariaFronts( list );
		this._cadeiaLeftFront( list );
		this.edges = list;
		this._lanterns( materials, rand );

		for ( const [ kit, mat, name ] of [ [ this.walls, materials.plaster, 'town-walls' ], [ this.stoneWalls, materials.stone, 'town-stone-walls' ], [ this.roofs, materials.roof, 'town-roofs' ] ] ) {

			if ( kit.empty ) continue;
			const mesh = new Mesh( kit.build(), mat );
			mesh.name = name;
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			mesh.staticVelocity = true;
			this.group.add( mesh );

		}

		scene.add( this.group );

	}

	// Wall lanterns along the lanes (every ~22 m, on the nearest house wall, 3.3 m up), lit from
	// dusk: a small iron lantern with glowing glass, and a light source for LocalLights.
	_lanterns( materials, rand ) {

		const T = this.terrain;
		const kit = new MeshKit();
		const warm = new Color( 1.0, 0.66, 0.36 );
		const SPACING = 22;
		const placed = [];
		for ( const st of OSM.streets ) {

			if ( ! /pedestrian|residential|living_street|steps|service|footway/.test( st.highway ) ) continue;
			let carry = SPACING * 0.5;
			for ( let i = 0; i + 1 < st.pts.length; i ++ ) {

				const a = st.pts[ i ], b = st.pts[ i + 1 ];
				const L = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] );
				let t = carry;
				while ( t < L ) {

					const x = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t / L, z = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t / L;
					t += SPACING;
					if ( Math.hypot( x, z * 0.7 ) > 520 ) continue;
					if ( placed.some( ( p ) => Math.hypot( p[ 0 ] - x, p[ 1 ] - z ) < 12 ) ) continue;
					const wall = this._nearestWallEdge( x, z, 5 );
					if ( ! wall ) continue;
					const { px, pz, nx, nz } = wall;
					// (not on São Tiago's front: it has its own, by the right window, Walls._saoTiagoChurch)
					if ( Math.hypot( px + 10.3, pz + 170.5 ) < 6 ) continue;
					// (nor on São Pedro's north wall or its annex's end to the Largo: none in the photos, -1512- and -1518-)
					if ( pz > 67 && pz < 72.4 && px > - 4.3 && px < 10 ) continue;
					const g = T.heightAt( px + nx, pz + nz );
					const lx = px + nx * 0.32, lz = pz + nz * 0.32, ly = g + 3.3;
					placed.push( [ x, z ] );
					const yaw = Math.atan2( - nz, nx );
					// bracket, cap, glass, base
					kit.vdata = [ 0, 0, 0, 0 ];
					kit.box( px + nx * 0.17, ly + 0.28, pz + nz * 0.17, 0.34, 0.04, 0.04, yaw );
					kit.box( lx, ly + 0.2, lz, 0.26, 0.05, 0.26, yaw );
					kit.box( lx, ly - 0.2, lz, 0.2, 0.05, 0.2, yaw );
					kit.vdata = [ 1, 0, 0, 0 ];
					kit.box( lx, ly, lz, 0.2, 0.36, 0.2, yaw, 'top bottom' );
					this.lights.push( { position: new Vector3( lx + nx * 0.25, ly - 0.05, lz + nz * 0.25 ), color: warm, intensity: 7, range: 13, kind: 'lantern', flicker: 0.05 } );

				}

				carry = t - L;

			}

		}

		// the big lantern the photo shows on the blue house going up Rua Dom João de Ornelas
		if ( this.blueLantern ) {

			const { x, z, wx, wz, y, yaw } = this.blueLantern;
			kit.vdata = [ 0, 0, 0, 0 ];
			kit.box( ( x + wx ) / 2, y + 0.42, ( z + wz ) / 2, 0.04, 0.05, Math.hypot( x - wx, z - wz ), Math.atan2( x - wx, z - wz ) );
			kit.box( x, y + 0.27, z, 0.34, 0.05, 0.34, yaw );
			kit.box( x, y + 0.36, z, 0.14, 0.12, 0.14, yaw );
			kit.box( x, y - 0.24, z, 0.18, 0.05, 0.18, yaw );
			const cos = Math.cos( yaw ), sin = Math.sin( yaw );
			for ( const [ u, v ] of [ [ 1, 1 ], [ 1, - 1 ], [ - 1, 1 ], [ - 1, - 1 ] ] ) kit.box( x + ( u * cos + v * sin ) * 0.115, y, z + ( v * cos - u * sin ) * 0.115, 0.03, 0.5, 0.03, yaw );
			kit.vdata = [ 1, 0, 0, 0 ];
			kit.box( x, y, z, 0.22, 0.46, 0.22, yaw, 'top bottom' );
			this.lights.push( { position: new Vector3( x, y - 0.05, z ), color: warm, intensity: 7, range: 13, kind: 'lantern', flicker: 0.05 } );

		}

		// lanterns placed by hand (the court between the Arco da Cadeia's arches: _cadeiaCourt), on a wall at
		// ( px, pz ) facing ( nx, nz ), y up
		for ( const { px, pz, nx, nz, y } of this.extraLanterns || [] ) {

			const lx = px + nx * 0.32, lz = pz + nz * 0.32, yaw = Math.atan2( - nz, nx );
			kit.vdata = [ 0, 0, 0, 0 ];
			kit.box( px + nx * 0.17, y + 0.28, pz + nz * 0.17, 0.34, 0.04, 0.04, yaw );
			kit.box( lx, y + 0.2, lz, 0.26, 0.05, 0.26, yaw );
			kit.box( lx, y - 0.2, lz, 0.2, 0.05, 0.2, yaw );
			kit.vdata = [ 1, 0, 0, 0 ];
			kit.box( lx, y, lz, 0.2, 0.36, 0.2, yaw, 'top bottom' );
			this.lights.push( { position: new Vector3( lx + nx * 0.25, y - 0.05, lz + nz * 0.25 ), color: warm, intensity: 7, range: 11, kind: 'lantern', flicker: 0.05 } );

		}

		if ( kit.empty ) return;
		const mesh = new Mesh( kit.build(), materials.lantern );
		mesh.name = 'lanterns';
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		mesh.staticVelocity = true;
		this.group.add( mesh );

	}

	// nearest house wall to (x, z) within r: the closest point and the wall's outward normal
	_nearestWallEdge( x, z, r ) {

		let best = null, bd = r;
		const key = Math.floor( x / 20 ) * 73856093 ^ Math.floor( z / 20 ) * 19349663;
		for ( const f of this.grid.get( key ) || [] ) {

			const P = f.poly;
			for ( let i = 0; i < P.length; i ++ ) {

				const a = P[ i ], b = P[ ( i + 1 ) % P.length ];
				const dx = b[ 0 ] - a[ 0 ], dz = b[ 1 ] - a[ 1 ], L2 = dx * dx + dz * dz;
				if ( L2 < 1 ) continue;
				const t = Math.max( 0.1, Math.min( 0.9, ( ( x - a[ 0 ] ) * dx + ( z - a[ 1 ] ) * dz ) / L2 ) );
				const px = a[ 0 ] + dx * t, pz = a[ 1 ] + dz * t;
				const d = Math.hypot( x - px, z - pz );
				if ( d < bd ) {

					const L = Math.sqrt( L2 );
					// outward for the counter-clockwise footprints; must face the street point
					const nx = dz / L, nz = - dx / L;
					if ( ( x - px ) * nx + ( z - pz ) * nz <= 0 ) continue;
					bd = d;
					best = { px, pz, nx, nz };

				}

			}

		}

		return best;

	}

	// A path of big pale limestone slabs set in the setts (the one across the square to Porta da Vila, as in
	// the photo): about a metre wide (or width), each slab 0.5-0.9 m long, nudged a little left or right of the
	// line (up to nudge either way).
	_slabPath( pts, width = 1, nudge = 0.15, [ LEN, MORE ] = [ 0.5, 0.4 ] ) {

		const T = this.terrain, kit = this.walls, rand = mulberry32( 2207 );
		kit.color = srgbToLinear( [ 0.82, 0.8, 0.74 ] );
		for ( let i = 0; i + 1 < pts.length; i ++ ) {

			const a = pts[ i ], b = pts[ i + 1 ];
			const L = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ), ux = ( b[ 0 ] - a[ 0 ] ) / L, uz = ( b[ 1 ] - a[ 1 ] ) / L;
			const yaw = Math.atan2( - uz, ux );
			for ( let d = 0; d < L - 0.3; ) {

				const len = Math.min( LEN + rand() * MORE, L - d ), w = ( 0.85 + rand() * 0.3 ) * width, off = ( rand() - 0.5 ) * 2 * nudge;
				const x = a[ 0 ] + ux * ( d + len / 2 ) - uz * off, z = a[ 1 ] + uz * ( d + len / 2 ) + ux * off;
				const y = T.heightAt( x, z );
				kit.vdata = [ len, 1, rand(), 0 ]; // no windows
				kit.box( x, y - 0.05, z, len - 0.03, 0.14, w, yaw, 'bottom' );
				d += len;

			}

		}

	}

	// for a street front laid over footprint f's wall along the line FRONT: its points (t metres along), the
	// ground, its plaster, and flat-painted parts, openings and pots standing out from it. The street is on the
	// side away from the footprint, unless streetSign says (a line closing off a yard, with the yard behind it)
	_frontTools( f, FRONT, streetSign = 0 ) {

		const T = this.terrain, kit = this.walls;
		const at = ( t ) => {

			let t0 = 0, i = 0;
			for ( ; i + 2 < FRONT.length; i ++ ) {

				const L = Math.hypot( FRONT[ i + 1 ][ 0 ] - FRONT[ i ][ 0 ], FRONT[ i + 1 ][ 1 ] - FRONT[ i ][ 1 ] );
				if ( t <= t0 + L ) break;
				t0 += L;

			}

			const a = FRONT[ i ], b = FRONT[ i + 1 ], L = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ), ux = ( b[ 0 ] - a[ 0 ] ) / L, uz = ( b[ 1 ] - a[ 1 ] ) / L;
			return { x: a[ 0 ] + ux * ( t - t0 ), z: a[ 1 ] + uz * ( t - t0 ), ux, uz, nx: - uz, nz: ux, yaw: Math.atan2( - uz, ux ) };

		};
		const sign = streetSign || ( pointInPolygon( at( 1 ).x + at( 1 ).nx * 0.5, at( 1 ).z + at( 1 ).nz * 0.5, f.poly ) ? - 1 : 1 );
		const out = ( t, d ) => {

			const p = at( t );
			return [ p.x + p.nx * sign * d, p.z + p.nz * sign * d ];

		};
		const ground = ( t ) => T.heightAt( ...out( t, 0.6 ) );
		// the plaster, a little proud of the wall, its foot painted and following the street
		const plaster = ( t0, t1, paint, seed ) => {

			const A = out( t0, 0.03 ), C = out( t1, 0.03 ), L = t1 - t0, ga = ground( t0 ), gc = ground( t1 ), g = Math.min( ga, gc ), base = f.base;
			const ha = f.roofH( A[ 0 ], A[ 1 ] ), hc = f.roofH( C[ 0 ], C[ 1 ] );
			kit.color = srgbToLinear( paint );
			kit.vdata = [ L, 1, seed, Math.max( - 0.95, Math.min( 0.95, ( gc - ga ) / L ) ) * 0.4 ];
			const p = at( ( t0 + t1 ) / 2 );
			kit.quadFacing( [ A[ 0 ], base, A[ 1 ] ], [ C[ 0 ], base, C[ 1 ] ], [ C[ 0 ], hc, C[ 1 ] ], [ A[ 0 ], ha, A[ 1 ] ], [ p.nx * sign, 0, p.nz * sign ],
				[ [ 0, base - g ], [ L, base - g ], [ L, hc - g ], [ 0, ha - g ] ] );

		};
		// flat-painted boxes standing out from the front, from t0 to t1, y0 to y1
		const PAINTED = [ 0, 0, 0.53, 4 ];
		const part = ( t0, t1, y0, y1, proud, c ) => {

			const [ x, z ] = out( ( t0 + t1 ) / 2, proud / 2 );
			kit.color = c;
			kit.vdata = PAINTED;
			kit.box( x, ( y0 + y1 ) / 2, z, t1 - t0, y1 - y0, proud, at( ( t0 + t1 ) / 2 ).yaw, 'bottom' );

		};
		const STONE = srgbToLinear( [ 0.72, 0.67, 0.56 ] );
		const GLASS = srgbToLinear( [ 0.07, 0.09, 0.11 ] ), DOOR = srgbToLinear( [ 0.08, 0.12, 0.28 ] ), BARS = srgbToLinear( [ 0.9, 0.9, 0.87 ] );
		const opening = ( t, y0, w, h, isDoor, door = DOOR, bars = BARS ) => {

			const F = 0.14;
			part( t - w / 2, t + w / 2, y0, y0 + h, 0.06, isDoor ? door : GLASS );
			if ( ! isDoor ) {

				part( t - 0.025, t + 0.025, y0, y0 + h, 0.075, bars );
				for ( const k of [ 0.33, 0.66 ] ) part( t - w / 2, t + w / 2, y0 + h * k - 0.02, y0 + h * k + 0.02, 0.075, bars );

			}

			part( t - w / 2 - F, t - w / 2, y0 - ( isDoor ? 0.2 : 0 ), y0 + h + F, 0.1, STONE );
			part( t + w / 2, t + w / 2 + F, y0 - ( isDoor ? 0.2 : 0 ), y0 + h + F, 0.1, STONE );
			part( t - w / 2, t + w / 2, y0 + h, y0 + h + F, 0.1, STONE );
			if ( ! isDoor ) part( t - w / 2 - F - 0.05, t + w / 2 + F + 0.05, y0 - 0.09, y0, 0.22, STONE );

		};
		// a pot on a sill: terracotta, leaves, a few flowers
		const pot = ( t, y, seed ) => {

			const r = mulberry32( seed );
			part( t - 0.1, t + 0.1, y, y + 0.17, 0.3, srgbToLinear( [ 0.66, 0.34, 0.2 ] ) );
			for ( let i = 0; i < 7; i ++ ) {

				const dt = ( r() - 0.5 ) * 0.34, dy = r() * 0.24, s = 0.05 + r() * 0.05, flower = i > 3;
				const c = flower ? srgbToLinear( [ 0.85, 0.12, 0.14 ] ) : srgbToLinear( [ 0.2, 0.38, 0.14 ] );
				part( t + dt - s, t + dt + s, y + 0.17 + dy, y + 0.17 + dy + s * 2, 0.26 + r() * 0.08, c );

			}

		};
		return { at, out, ground, plaster, part, opening, pot, STONE };

	}

	// Up the Travessa Arco da Cadeia from the arch, on the right going up (on the left looking down at the arch from
	// its top, photo references/...-1336-75eb9309-...): one house painted ochre across the whole front of the small
	// house by the arch and the first two metres of the next: an ochre foot, an ochre band up each corner, a green
	// door half glazed in an ochre frame with two stone steps down to the lane, a tall arched niche either side of
	// it, a window over it in an ochre frame; then a blue band up the next house, white over a blue foot, loose
	// rough rocks at its foot, a little bed of greenery and a climbing plant where the two meet
	_cadeiaLeftFront( list ) {

		const find = ( id ) => list.find( ( q ) => q.b.id === id );
		const fa = find( 299083837 ), fb = find( 299083836 ), C = cadeiaLane(), F = this.terrain.cadeia;
		if ( ! fa || ! fb || ! C || ! F?.steps ) return;
		const OCHRE = srgbToLinear( [ 0.84, 0.6, 0.2 ] ), BLUE = srgbToLinear( [ 0.1, 0.27, 0.78 ] ), WHITE = [ 0.93, 0.92, 0.89 ];
		const GREEN = srgbToLinear( [ 0.08, 0.22, 0.19 ] ), GLASS = srgbToLinear( [ 0.08, 0.09, 0.1 ] ), BAR = srgbToLinear( [ 0.9, 0.9, 0.87 ] );
		const NICHE = srgbToLinear( [ 0.8, 0.8, 0.77 ] ), STEP = srgbToLinear( [ 0.62, 0.61, 0.57 ] );
		// the lane's tread before a point (its steps' levels, TerrainData's)
		const lane = ( x, z ) => {

			const d = ( x - C.o[ 0 ] ) * C.u[ 0 ] + ( z - C.o[ 1 ] ) * C.u[ 1 ], st = F.steps.find( ( q ) => d >= q.f && d < q.b ) || ( d < 0 ? F.steps[ 0 ] : F.steps.at( - 1 ) );
			return st.yf + ( st.yb - st.yf ) * Math.min( 1, Math.max( 0, ( d - st.f ) / ( st.b - st.f ) ) );

		};
		// the small house by the arch: its whole front
		{

			const tools = this._frontTools( fa, [ [ 54.1, - 16.8 ], [ 50.5, - 19.1 ] ] ), { out, plaster, part } = tools;
			const L = Math.hypot( 3.6, 2.3 ), g = ( t ) => lane( ...out( t, 0.8 ) );
			plaster( 0, L, [ 0.84, 0.6, 0.2 ], 0.37 );
			part( 0, 0.4, fa.base, fa.roofH( 53.9, - 17 ), 0.06, OCHRE );
			// the door, near its far end, two steps up from the lane
			const td = 3.75, DW = 0.92, DH = 2.1, F2 = 0.16, gd = g( td ), y0 = gd + 0.36;
			part( td - DW / 2 - F2, td + DW / 2 + F2, y0 - 0.02, y0 + DH + F2, 0.05, OCHRE );
			part( td - DW / 2, td + DW / 2, y0, y0 + DH, 0.07, GREEN );
			part( td - DW / 2 + 0.1, td + DW / 2 - 0.1, y0 + DH * 0.5, y0 + DH - 0.12, 0.08, GLASS );
			part( td - 0.015, td + 0.015, y0 + DH * 0.5, y0 + DH - 0.12, 0.085, BAR );
			for ( const k of [ 0.62, 0.75, 0.88 ] ) part( td - DW / 2 + 0.1, td + DW / 2 - 0.1, y0 + DH * k - 0.012, y0 + DH * k + 0.012, 0.085, BAR );
			part( td - DW / 2 - 0.12, td + DW / 2 + 0.12, gd - 0.3, gd + 0.18, 0.62, STEP );
			part( td - DW / 2 - 0.08, td + DW / 2 + 0.08, gd - 0.3, gd + 0.36, 0.32, STEP );
			const [ cx, cz ] = out( td, 0.31 ), yaw = tools.at( td ).yaw;
			this.colliders.addBox( new Vector3( cx, ( gd - 0.3 + gd + 0.18 ) / 2, cz ), new Vector3( DW / 2 + 0.12, 0.24, 0.31 ), yaw, { walkable: true, tag: 'porch' } );
			// two loose terracotta slabs lying by the steps' foot, toward the arch (photo -1336-)
			for ( const [ t, d, w ] of [ [ td - DW / 2 - 0.62, 0.5, 0.55 ], [ td - DW / 2 - 0.35, 0.78, 0.45 ] ] ) {

				const [ x, z ] = out( t, d );
				this.walls.color = srgbToLinear( [ 0.64, 0.3, 0.18 ] );
				this.walls.vdata = [ 0, 0, 0.53, 4 ];
				this.walls.box( x, g( t ) + 0.03, z, w, 0.05, 0.26, yaw + 0.25 );

			}
			// the window over it, in an ochre frame, white sashes
			const yw = y0 + DH + 2.0; // (the upper floor's, as high as the photo has it)
			part( td - 0.52, td + 0.52, yw - 0.14, yw + 1.24, 0.05, OCHRE );
			part( td - 0.38, td + 0.38, yw, yw + 1.1, 0.06, GLASS );
			part( td - 0.02, td + 0.02, yw, yw + 1.1, 0.07, BAR );
			for ( const k of [ 0.33, 0.66 ] ) part( td - 0.38, td + 0.38, yw + 1.1 * k - 0.015, yw + 1.1 * k + 0.015, 0.07, BAR );
			// the arched niche on the arch's side of the door
			this._cadeiaNiche( part, 1.5, g( 1.5 ) + 1.2, NICHE );

		}

		// the next house: its first two metres ochre, the other niche, the ochre band at the corner, then blue
		{

			const tools = this._frontTools( fb, [ [ 50.5, - 19.1 ], [ 44.9, - 21.7 ] ] ), { out, plaster, part } = tools;
			const L = Math.hypot( 5.6, 2.6 ), g = ( t ) => lane( ...out( t, 0.8 ) );
			plaster( 0, 1.93, [ 0.84, 0.6, 0.2 ], 0.39 );
			plaster( 1.93, L, [ 0.1, 0.27, 0.78 ], 0.41 );
			const top = fb.roofH( ...out( 1.9, - 0.3 ) );
			part( 1.16, 1.93, fb.base, top, 0.06, OCHRE );
			part( 1.93, 2.73, fb.base, top, 0.06, BLUE );
			this._cadeiaNiche( part, 0.9, g( 0.9 ) + 1.2, NICHE );
			// at the blue house's foot (photo -1336-, its bottom left corner): rough limestone rocks loose and half
			// sunk along the wall, a small bed of greenery where the two houses meet, a climbing plant up the wall
			const yaw = tools.at( 2 ).yaw, r = mulberry32( 1336 ), kitW = this.walls;
			const rock = ( t, d, y, sx, sy, sz, c ) => {

				const [ x, z ] = out( t, d );
				kitW.color = srgbToLinear( c );
				kitW.vdata = [ 0, 0, 0.53, 4 ];
				kitW.box( x, y, z, sx, sy, sz, yaw + ( r() - 0.5 ) * 0.9 );

			};
			// (as the photo up the lane shows it, references/...-1418-942c5f1d-...: no pile of rocks but a broad bank of
			// loose cobbles sloping from the wall down onto the steps' ends, rising with the lane; a few stones loose
			// on it)
			{

				const kS = this.stoneWalls, T0 = 2.95, T1 = L - 0.05, W = 1.45, CS = 0.25, RISE = 0.4;
				const ts = [];
				for ( let t = T0; t < T1 + 1e-6; t += CS ) ts.push( Math.min( t, T1 ) );
				// (its toe running out onto the treads at their own level; toward the wall it rises over their steps,
				// smoothed along)
				const foot = ts.map( ( t ) => lane( ...out( t, W ) ) + 0.02 );
				const mid = ts.map( ( t ) => Math.max( ...[ - 0.5, - 0.25, 0, 0.25, 0.5 ].map( ( k ) => lane( ...out( t + k, W * 0.5 ) ) ) ) + 0.05 );
				const hAt = ( i, d ) => foot[ i ] + ( mid[ i ] - foot[ i ] ) * Math.min( 1, ( 1 - d / W ) * 1.6 ) + RISE * ( 1 - d / W ) ** 1.4;
				const V3 = ( t, d, y ) => { const q = out( t, d ); return [ q[ 0 ], y, q[ 1 ] ]; };
				const o0 = out( 0, 0 ), o1 = out( 0, 1 ), o2 = out( 1, 0 ), n = [ o1[ 0 ] - o0[ 0 ], o1[ 1 ] - o0[ 1 ] ], along = [ o2[ 0 ] - o0[ 0 ], o2[ 1 ] - o0[ 1 ] ];
				kS.color = [ 0.86, 0.86, 0.82 ];
				kS.vdata = [ 0, 0, 0, 2 ];
				for ( let i = 0; i + 1 < ts.length; i ++ ) {

					for ( let d = 0.02; d < W - 1e-6; d += CS ) {

						const e = Math.min( W, d + CS );
						kS.quadFacing( V3( ts[ i ], d, hAt( i, d ) ), V3( ts[ i + 1 ], d, hAt( i + 1, d ) ), V3( ts[ i + 1 ], e, hAt( i + 1, e ) ), V3( ts[ i ], e, hAt( i, e ) ), [ 0, 1, 0 ],
							[ [ ts[ i ], d ], [ ts[ i + 1 ], d ], [ ts[ i + 1 ], e ], [ ts[ i ], e ] ] );
						const c = out( ( ts[ i ] + ts[ i + 1 ] ) / 2, ( d + e ) / 2 ), top = ( hAt( i, ( d + e ) / 2 ) + hAt( i + 1, ( d + e ) / 2 ) ) / 2;
						this.colliders.addBox( new Vector3( c[ 0 ], top - 0.5, c[ 1 ] ), new Vector3( ( ts[ i + 1 ] - ts[ i ] ) / 2 + 0.01, 0.5, ( e - d ) / 2 + 0.01 ), yaw, { walkable: true, tag: 'ground' } );

					}

					// its edge over the steps, down to them
					kS.quadFacing( V3( ts[ i ], W, foot[ i ] - 0.3 ), V3( ts[ i + 1 ], W, foot[ i + 1 ] - 0.3 ), V3( ts[ i + 1 ], W, hAt( i + 1, W ) ), V3( ts[ i ], W, hAt( i, W ) ), [ n[ 0 ], 0, n[ 1 ] ],
						[ [ ts[ i ], 0 ], [ ts[ i + 1 ], 0 ], [ ts[ i + 1 ], 0.3 ], [ ts[ i ], 0.3 ] ] );

				}

				// (its ends, down to the lane)
				for ( const [ i, sgn ] of [ [ 0, - 1 ], [ ts.length - 1, 1 ] ] ) {

					for ( let d = 0.02; d < W - 1e-6; d += CS ) {

						const e = Math.min( W, d + CS );
						kS.quadFacing( V3( ts[ i ], d, foot[ i ] - 0.3 ), V3( ts[ i ], e, foot[ i ] - 0.3 ), V3( ts[ i ], e, hAt( i, e ) ), V3( ts[ i ], d, hAt( i, d ) ), [ along[ 0 ] * sgn, 0, along[ 1 ] * sgn ] );

					}

				}

				for ( let i = 0; i < 14; i ++ ) {

					const t = T0 + 0.2 + r() * ( T1 - T0 - 0.4 ), d = 0.1 + r() * ( W - 0.3 ), s0 = 0.1 + r() * 0.12, k = Math.min( ts.length - 1, Math.round( ( t - T0 ) / CS ) );
					const v = 0.5 + r() * 0.22;
					rock( t, d, hAt( k, d ) + s0 * 0.15, s0 * ( 0.8 + r() * 0.5 ), s0 * 0.45, s0 * ( 0.7 + r() * 0.5 ), [ v, v * 0.97, v * 0.9 ] );

				}

			}

			// the bed: a low edge of rough stones, earth, tufts of green
			const b0 = 1.95, b1 = 2.95, gb = g( 2.4 );
			for ( let i = 0; i < 9; i ++ ) rock( b0 + ( b1 - b0 ) * i / 8, 0.55 + ( r() - 0.5 ) * 0.06, gb + 0.08, 0.2, 0.22, 0.16, [ 0.66, 0.64, 0.6 ] );
			rock( b0 - 0.02, 0.28, gb + 0.08, 0.16, 0.22, 0.5, [ 0.64, 0.62, 0.58 ] );
			rock( ( b0 + b1 ) / 2, 0.27, gb + 0.12, b1 - b0, 0.04, 0.5, [ 0.28, 0.22, 0.16 ] );
			for ( let i = 0; i < 70; i ++ ) {

				const t = b0 + 0.05 + r() * ( b1 - b0 - 0.1 ), d = 0.05 + r() * 0.45, h = 0.06 + r() * r() * 0.32, s0 = 0.05 + r() * 0.07;
				rock( t, d, gb + 0.14 + h / 2, s0, h, s0, r() < 0.5 ? [ 0.2, 0.36, 0.13 ] : [ 0.28, 0.44, 0.16 ] );

			}

			// the climbing plant: a thin stem wandering up the wall from the bed, a few leaves on it
			{

				let t = 2.35, y = gb + 0.2;
				for ( let i = 0; i < 16; i ++ ) {

					const dt = ( r() - 0.5 ) * 0.22, dy = 0.14 + r() * 0.1;
					rock( t + dt / 2, 0.03, y + dy / 2, Math.abs( dt ) + 0.015, dy, 0.015, [ 0.24, 0.2, 0.14 ] );
					t += dt; y += dy;
					if ( r() < 0.6 ) rock( t + ( r() - 0.5 ) * 0.1, 0.05, y, 0.07, 0.05, 0.03, [ 0.22, 0.38, 0.14 ] );

				}

			}

		}

	}

	// a tall blind niche with a round head, set in a whitewashed front (its shade a little darker), at t along it
	_cadeiaNiche( part, t, y0, color ) {

		const w = 0.48, h = 1.25, N = 8;
		part( t - w / 2, t + w / 2, y0, y0 + h, 0.012, color );
		for ( let k = 0; k < N; k ++ ) {

			const x0 = - w / 2 + w * k / N, x1 = x0 + w / N, xm = ( x0 + x1 ) / 2;
			part( t + x0, t + x1, y0 + h - 0.01, y0 + h + Math.sqrt( Math.max( 0, ( w / 2 ) ** 2 - xm * xm ) ), 0.012, color );

		}

	}

	// Behind Praça de Santa Maria's terrace, as the photo (references/...-1113-814e8453-...) shows them over the
	// wall, each opening placed as there. From the north: the white house of two low storeys, four windows in grey
	// stone frames over its shop doors, then a narrow bay between two blue pilasters, its window wider; the low
	// annex's plain white front, a Gothic doorway in it; the tall house of three storeys, a blue pilaster at its
	// corner, a blue band under the top floor, its two top windows opening onto iron balconies.
	_santaMariaFronts( list ) {

		const find = ( id ) => list.find( ( q ) => q.b.id === id );
		const BLUE = srgbToLinear( [ 0.1, 0.27, 0.78 ] ), WHITE = [ 0.93, 0.92, 0.89 ], IRON = srgbToLinear( [ 0.05, 0.05, 0.05 ] );
		const WOOD = srgbToLinear( [ 0.22, 0.12, 0.07 ] ), GREEN = srgbToLinear( [ 0.06, 0.2, 0.17 ] );
		// the white house
		const fw = find( 299063325 );
		if ( fw ) {

			const { ground, plaster, part, opening, pot } = this._frontTools( fw, [ [ - 16.7, - 20 ], [ - 14.2, - 37.3 ] ] );
			const L = Math.hypot( 2.5, 17.3 ), eave = fw.roofH( - 14.6, - 30 );
			plaster( 0, L, WHITE, 0.31 );
			part( 14.3, 14.62, fw.base, eave, 0.08, BLUE );
			part( L - 0.5, L, fw.base, eave, 0.1, BLUE );
			const gU = ground( 11 );
			for ( const [ i, t ] of [ 5.84, 8.12, 10.39, 12.66 ].entries() ) {

				opening( t, gU + 3.6, 0.82, 1.4, false );
				pot( t + 0.15, gU + 3.6, 1131 + i );

			}

			opening( 15.12, gU + 3.6, 1.0, 1.45, false );
			for ( const [ t, w, c ] of [ [ 5.84, 1.2, WOOD ], [ 8.12, 1.3, GREEN ], [ 10.39, 1.0, WOOD ], [ 12.66, 1.0, WOOD ], [ 15.25, 1.1, WOOD ] ] ) opening( t, ground( t ), w, 2.25, true, c );

		}

		// the annex: plain white, the Gothic doorway (a pointed arch of two arcs) in a band of grey stone
		const fa = find( '299063419a' );
		if ( fa ) {

			const { ground, plaster, part, STONE } = this._frontTools( fa, [ [ - 14.2, - 37.3 ], [ - 14.15, - 44.5 ] ] );
			plaster( 0, Math.hypot( 0.05, 7.2 ), WHITE, 0.43 );
			const t0 = 3.7, g = ground( t0 ), spring = g + 1.5;
			const arch = ( w, rise ) => ( s ) => {

				const a = Math.abs( s ), R = w;
				return a > w / 2 ? - Infinity : spring + Math.sqrt( Math.max( 0, R * R - ( a + w / 2 ) ** 2 ) ) * rise;

			};
			const N = 14;
			for ( const [ w, c, proud ] of [ [ 1.42, STONE, 0.08 ], [ 1.1, WOOD, 0.1 ] ] ) {

				const top = arch( w, 1 );
				for ( let k = 0; k < N; k ++ ) {

					const s0 = - w / 2 + w * k / N, s1 = s0 + w / N, y1 = top( ( s0 + s1 ) / 2 );
					part( t0 + s0, t0 + s1, g - 0.05, y1, proud, c );

				}

			}

		}

		// an iron balcony on a stone slab before a door-window at t, its floor at y, on the front of tools
		const balcony = ( { at, out, part, opening }, t, y, w = 1.32 ) => {

			opening( t, y + 0.1, 0.9, 1.95, false );
			part( t - w / 2 - 0.02, t + w / 2 + 0.02, y, y + 0.1, 0.5, srgbToLinear( [ 0.7, 0.66, 0.58 ] ) );
			const kit = this.walls, yaw = at( t ).yaw, rail = ( tt, d, y0, y1, sx, sz ) => {

				const [ x, z ] = out( tt, d );
				kit.box( x, ( y0 + y1 ) / 2, z, sx, y1 - y0, sz, yaw );

			};
			kit.color = IRON;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			rail( t, 0.46, y + 0.95, y + 1.0, w, 0.04 );
			rail( t, 0.46, y + 0.17, y + 0.21, w, 0.03 );
			const n = Math.round( w / 0.21 );
			for ( let k = - n; k <= n; k ++ ) rail( t + k * w / 2 / n, 0.46, y + 0.1, y + 0.95, 0.018, 0.018 );
			for ( const sd of [ - 1, 1 ] ) {

				rail( t + sd * ( w / 2 - 0.02 ), 0.25, y + 0.95, y + 1.0, 0.04, 0.44 );
				for ( const d of [ 0.12, 0.24, 0.36 ] ) rail( t + sd * ( w / 2 - 0.02 ), d, y + 0.1, y + 0.95, 0.018, 0.018 );

			}

		};

		// the tall house (and the photo from the north corner, -1151-): three bays between two blue pilasters, a
		// blue band under the top floor, three balconies along it
		const ft = find( '299063419c' );
		if ( ft ) {

			const tools = this._frontTools( ft, [ [ - 14.15, - 44.5 ], [ - 14.12, - 53.05 ] ] ), { ground, plaster, part, opening } = tools;
			const L = Math.hypot( 0.03, 8.55 ), eave = ft.roofH( - 14.6, - 48.8 ), g = ground( 2.5 );
			plaster( 0, L, WHITE, 0.53 );
			part( 0, 0.45, ft.base, eave, 0.1, BLUE );
			part( L - 0.45, L, ft.base, eave, 0.1, BLUE );
			part( 0, L, g + 4.82, g + 4.97, 0.06, BLUE );
			opening( 1.15, g + 1.45, 0.82, 0.9, false );
			opening( 2.6, g, 1.0, 2.25, true, GREEN );
			opening( 5.15, g + 1.45, 0.82, 0.9, false );
			opening( 7.4, g, 1.0, 2.25, true, WOOD );
			for ( const t of [ 2.6, 5.15, 7.4 ] ) {

				opening( t, g + 2.95, 0.88, 1.15, false );
				balcony( tools, t, g + 4.95, 1.2 );

			}

		}

		// the house past it, set back, lower, a blue pilaster at its far corner
		const fe = find( '299063419e' );
		if ( fe ) {

			const tools = this._frontTools( fe, [ [ - 15.1, - 53.05 ], [ - 15.1, - 59.45 ] ] ), { ground, plaster, part, opening, pot } = tools;
			const L = 6.4, eave = fe.roofH( - 15.5, - 56 ), g = ground( 3 );
			plaster( 0, L, WHITE, 0.61 );
			part( L - 0.45, L, fe.base, eave, 0.1, BLUE );
			for ( const [ i, t ] of [ 1.6, 4.3 ].entries() ) {

				opening( t, g + 3.4, 0.82, 1.3, false );
				pot( t, g + 3.4, 1151 + i );

			}

			opening( 1.6, g, 1.0, 2.2, true, WOOD );
			opening( 4.3, g + 1.2, 0.82, 1.1, false );

		}

		// the Museu Municipal's side down the lane south of the square (photo -1411-): its red foot (Town's) with
		// small vents in stone frames, one barred, the upper floor's windows in grey stone frames, a door near the
		// Largo
		const fm = find( 299063768 );
		if ( fm ) {

			const tools = this._frontTools( fm, [ [ - 13, - 24.6 ], [ 1.3, - 22 ], [ 10, - 20.4 ] ] ), { ground, part, opening, STONE } = tools;
			const tx = ( x ) => x <= 1.3 ? ( x + 13 ) / 0.9839 : 14.53 + ( x - 1.3 ) / 0.9834;
			const DARKV = srgbToLinear( [ 0.06, 0.06, 0.06 ] );
			for ( const x of [ - 11.5, - 9.2, - 6.95, - 4.7, - 2.2, - 0.15, 4.6, 7.4 ] ) {

				const t = tx( x );
				opening( t, ground( t ) + 3.3, 0.9, 1.35, false );

			}

			// (its green double door across the lane from the steps' end, photo -2021-)
			opening( tx( 7.4 ), ground( tx( 7.4 ) ), 1.65, 2.45, true, GREEN );
			part( tx( 7.4 ) - 0.012, tx( 7.4 ) + 0.012, ground( tx( 7.4 ) ), ground( tx( 7.4 ) ) + 2.45, 0.08, srgbToLinear( [ 0.03, 0.12, 0.1 ] ) );
			// the vents low in the red foot: stone frames, dark inside; the bigger one barred
			for ( const [ x, w, h, y, bars ] of [ [ - 10.0, 0.4, 0.28, 0.5, false ], [ - 6.5, 0.55, 0.5, 0.35, true ], [ - 5.9, 0.32, 0.26, 0.55, false ], [ - 3.0, 0.42, 0.34, 0.45, false ], [ - 0.5, 0.36, 0.28, 0.5, false ], [ 2.8, 0.5, 0.3, 0.75, false ] ] ) {

				const t = tx( x ), g = ground( t ) + y;
				part( t - w / 2 - 0.1, t + w / 2 + 0.1, g - 0.1, g + h + 0.1, 0.07, STONE );
				part( t - w / 2, t + w / 2, g, g + h, 0.09, DARKV );
				if ( bars ) for ( let k = 1; k < 4; k ++ ) part( t - w / 2 + w * k / 4 - 0.012, t - w / 2 + w * k / 4 + 0.012, g, g + h, 0.11, IRON );

			}

		}

		// the Telheiro, on the north side over the lane falling along the wall's north arm (photo -1151-): its
		// porch the length of its front, on a platform of rough grey stone, level with the lane's top, the lane
		// dropping away under its east end; stone columns, a white beam, a lean-to of Roman tiles, big pots of red
		// geraniums between the columns. The house white over a yellow foot, a yellow pilaster at its west
		// corner and a yellow band under the eave, balconies along the upper floor.
		const fh = find( 298877060 );
		if ( fh ) {

			const A = TELHEIRO.wall[ 0 ], B = TELHEIRO.wall[ 1 ], L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
			const tools = this._frontTools( fh, [ A, B ] ), { at, out, plaster, part, opening } = tools;
			const P = TELHEIRO.floor, D = TELHEIRO.depth, eave = fh.roofH( ...out( L / 2, 0.1 ) ), T = this.terrain;
			const YELLOW = srgbToLinear( [ 0.88, 0.66, 0.2 ] ), COLUMN = srgbToLinear( [ 0.84, 0.82, 0.77 ] ), PAINTED = [ 0, 0, 0.53, 4 ];
			plaster( 0, L, WHITE, 0.29 );
			part( 0, L, P - 0.1, P + 0.62, 0.04, YELLOW ); // (its foot: over the porch's floor, not the lane's)
			part( 0, 0.5, fh.base, eave, 0.1, YELLOW );
			part( 0, L, eave - 0.4, eave - 0.12, 0.08, YELLOW );
			// the platform: rough grey stone from the lane up to the porch's floor, slabs on top
			const stone = this.stoneWalls, yaw = at( 0 ).yaw;
			for ( let t = 0; t < L - 0.01; t += 1 ) {

				const t1 = Math.min( L, t + 1 ), [ x, z ] = out( ( t + t1 ) / 2, D / 2 ), lo = Math.min( P, T.heightAt( ...out( ( t + t1 ) / 2, D + 0.4 ) ) ) - 0.4;
				stone.color = [ 0.86, 0.86, 0.83 ];
				stone.vdata = [ 41.3 + t, 0.6, 0, 0 ];
				stone.box( x, ( lo + P - 0.06 ) / 2, z, t1 - t + 0.01, P - 0.06 - lo, D, yaw, 'top' );
				stone.color = [ 0.95, 0.93, 0.88 ];
				stone.vdata = [ 0.29, 0.4, 0, 1 ];
				stone.box( x, P - 0.03, z, t1 - t + 0.01, 0.06, D + 0.08, yaw, 'bottom' );
				this.colliders.addBox( new Vector3( x, ( lo + P ) / 2, z ), new Vector3( ( t1 - t ) / 2, ( P - lo ) / 2, D / 2 ), yaw, { walkable: true, tag: 'porch' } );

			}

			// the columns, the beam over them, the pots between
			const kit = this.walls, n = Math.round( ( L - 1.2 ) / 2.8 ), cols = [];
			for ( let i = 0; i <= n; i ++ ) cols.push( 0.6 + ( L - 1.2 ) * i / n );
			kit.vdata = PAINTED;
			kit.color = COLUMN;
			for ( const t of cols ) {

				const [ x, z ] = out( t, D - 0.25 );
				kit.box( x, P + 0.08, z, 0.42, 0.16, 0.42, yaw );
				for ( const a of [ 0, Math.PI / 4 ] ) kit.box( x, P + 1.32, z, 0.28, 2.32, 0.28, yaw + a );
				kit.box( x, P + 2.55, z, 0.42, 0.14, 0.42, yaw );
				this.colliders.addBox( new Vector3( x, P + 1.3, z ), new Vector3( 0.18, 1.3, 0.18 ), yaw, { walkable: false, tag: 'column' } );

			}

			kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
			{

				const [ x, z ] = out( L / 2, D - 0.25 );
				kit.box( x, P + 2.75, z, L, 0.26, 0.32, yaw );

			}

			const r = mulberry32( 1151 );
			for ( let i = 0; i + 1 < cols.length; i += 1 ) {

				if ( i % 2 === 1 && r() < 0.6 ) continue;
				const t = ( cols[ i ] + cols[ i + 1 ] ) / 2 + ( r() - 0.5 ) * 0.6, [ x, z ] = out( t, D - 0.45 );
				kit.color = srgbToLinear( [ 0.66, 0.34, 0.2 ] );
				kit.box( x, P + 0.3, z, 0.5, 0.6, 0.5, yaw + r() );
				for ( let k = 0; k < 40; k ++ ) {

					const a = r() * 6.28, d = r() * 0.38, s = 0.07 + r() * 0.08;
					kit.color = srgbToLinear( r() < 0.3 ? [ 0.85, 0.1, 0.12 ] : [ 0.17 + r() * 0.08, 0.34 + r() * 0.12, 0.1 ] );
					kit.box( x + Math.cos( a ) * d, P + 0.65 + r() * 0.45 * ( 1 - d / 0.4 ), z + Math.sin( a ) * d, s, s, s, r() * 3 );

				}

			}

			// the lean-to: tiles from over the beam up to the wall, white under it
			{

				const y0 = P + 2.9, y1 = P + 3.45, o = D + 0.3, sl = Math.hypot( o, y1 - y0 );
				const V = ( t, d, y ) => { const [ x, z ] = out( t, d ); return [ x, y, z ]; };
				this.roofs.color = [ 1, 1, 1 ];
				this.roofs.vdata = [ 0.71, 0.55, 0, 0 ];
				this.roofs.quadFacing( V( - 0.2, 0, y1 ), V( L + 0.2, 0, y1 ), V( L + 0.2, o, y0 ), V( - 0.2, o, y0 ), [ 0, 1, 0 ], [ [ 0, 0 ], [ L + 0.4, 0 ], [ L + 0.4, sl ], [ 0, sl ] ] );
				const O0 = V( 0, 0, 0 ), O1 = V( 0, 1, 0 );
				this.roofs.quadFacing( V( - 0.2, o, y0 ), V( L + 0.2, o, y0 ), V( L + 0.2, o, y0 - 0.1 ), V( - 0.2, o, y0 - 0.1 ), [ O1[ 0 ] - O0[ 0 ], 0, O1[ 2 ] - O0[ 2 ] ], [ [ 0, 0 ], [ L + 0.4, 0 ], [ L + 0.4, 0.1 ], [ 0, 0.1 ] ] );
				kit.vdata = PAINTED;
				kit.color = srgbToLinear( [ 0.9, 0.89, 0.86 ] );
				kit.quadFacing( V( - 0.2, 0, y1 - 0.08 ), V( L + 0.2, 0, y1 - 0.08 ), V( L + 0.2, o, y0 - 0.08 ), V( - 0.2, o, y0 - 0.08 ), [ 0, - 1, 0 ] );

			}

			// the doors and windows under the porch, balconies over it
			const bays = [ 1.9, 4.7, 7.5, 10.3, 13.1, 15.4 ].filter( ( t ) => t < L - 0.6 );
			for ( const [ i, t ] of bays.entries() ) {

				if ( i % 3 === 1 ) opening( t, P, 1.05, 2.3, true, WOOD );
				else opening( t, P + 1.0, 0.85, 1.3, false );
				balcony( tools, t, P + 3.55, 1.25 );

			}

		}

	}

	// Rua Dom João de Ornelas going up from the curtain's corner (photo references/...-img-4391), over the long
	// footprint's street walls: the blue house, a blue foot, corner pilasters and frieze, stone window frames, pots
	// on the sills; then the white one, a yellow pilaster where it starts, a stone ledge along the first floor,
	// pots on it. Each opening is placed as in the photo, so these fronts cover the wall's regular rhythm.
	_ornelasFronts( list ) {

		const f = list.find( ( q ) => q.b.id === 299088554 );
		if ( ! f ) return;
		const FRONT = [ [ 66.4, 118.9 ], [ 57.7, 125.3 ], [ 50, 129.3 ] ], BLUE_END = 6.8, BEND = Math.hypot( 8.7, 6.4 ), END = BEND + Math.hypot( 7.7, 4 );
		const { at, out, ground, plaster, part, opening, pot, STONE } = this._frontTools( f, FRONT );
		const BLUE = srgbToLinear( [ 0.08, 0.2, 0.72 ] ), YELLOW = srgbToLinear( [ 0.88, 0.66, 0.2 ] ), WHITE = srgbToLinear( [ 0.92, 0.91, 0.87 ] );
		for ( const [ t0, t1, paint, seed ] of [ [ 0, BLUE_END, [ 0.08, 0.2, 0.72 ], 0.0722 ], [ BLUE_END, BEND, [ 0.93, 0.92, 0.89 ], 0.31 ], [ BEND, END, [ 0.93, 0.92, 0.89 ], 0.37 ] ] ) plaster( t0, t1, paint, seed );

		const eave = ( t ) => f.roofH( ...out( t, 0.1 ) );
		// the blue house: its door and two windows, three windows over them
		part( 0, 0.7, f.base, eave( 0 ), 0.14, BLUE ); // the corner pilaster
		part( BLUE_END - 0.35, BLUE_END, f.base, eave( BLUE_END ), 0.12, BLUE );
		part( 0, BLUE_END, eave( 3 ) - 1.2, eave( 3 ) - 0.8, 0.08, BLUE ); // the frieze's bands
		part( 0, BLUE_END, eave( 3 ) - 0.32, eave( 3 ), 0.22, BLUE );
		const g = ( t ) => ground( t );
		opening( 2.3, g( 2.3 ), 1.1, 2.3, true );
		opening( 4, g( 4 ) + 0.95, 0.72, 1.2, false );
		opening( 5.5, g( 5.5 ) + 0.95, 0.62, 1.2, false );
		const upBlue = 40;
		for ( const [ i, t ] of [ 1.9, 3.8, 5.45 ].entries() ) {

			opening( t, upBlue, 0.78, 1.35, false );
			pot( t - 0.22, upBlue, 11 + i );
			pot( t + 0.22, upBlue, 21 + i );

		}

		// the white house: a yellow pilaster, doors and windows, a stone ledge, four windows over it
		part( BLUE_END, BLUE_END + 0.25, f.base, eave( BLUE_END ), 0.08, YELLOW );
		part( END - 2.6, END - 2.4, f.base, eave( END - 2.5 ), 0.06, YELLOW );
		for ( const [ t, door ] of [ [ 8.2, true ], [ 9.6, false ], [ 12.1, false ], [ 13.6, true ], [ 15.2, false ], [ 16.7, true ] ] ) door ? opening( t, g( t ), 1, 2.2, true ) : opening( t, g( t ) + 0.95, 0.68, 1.15, false );
		const ledge = 40.35, upWhite = 40.8;
		part( BLUE_END + 0.25, BEND - 0.02, ledge - 0.1, ledge, 0.28, STONE );
		part( BEND + 0.02, 15, ledge - 0.1, ledge, 0.28, STONE );
		for ( const [ i, t ] of [ 8.3, 9.9, 12.1, 13.7 ].entries() ) {

			opening( t, upWhite, 0.72, 1.2, false );
			pot( t + 0.75, ledge, 31 + i );

		}

		// the white house's roof stands a little over the blue one's, its tiles older and greyer: laid over the
		// footprint's single roof from the cornice to the ridge. The cornice and its course of tiles follow the eave.
		const kit = this.walls, LIFT = 0.25, TILE = srgbToLinear( [ 0.5, 0.3, 0.22 ] );
		const band = ( t0, t1, y0, y1, proud, c ) => {

			const A = out( t0, proud ), C = out( t1, proud ), A0 = out( t0, 0 ), C0 = out( t1, 0 ), ya = eave( t0 ), yc = eave( t1 ), p = at( ( t0 + t1 ) / 2 ), n = out( ( t0 + t1 ) / 2, 1 ), m = out( ( t0 + t1 ) / 2, 0 );
			const want = [ n[ 0 ] - m[ 0 ], 0, n[ 1 ] - m[ 1 ] ], uv = [ [ 0, 0 ], [ 1, 0 ], [ 1, 1 ], [ 0, 1 ] ];
			kit.color = c;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.quadFacing( [ A[ 0 ], ya + y0, A[ 1 ] ], [ C[ 0 ], yc + y0, C[ 1 ] ], [ C[ 0 ], yc + y1, C[ 1 ] ], [ A[ 0 ], ya + y1, A[ 1 ] ], want, uv );
			kit.quadFacing( [ A[ 0 ], ya + y1, A[ 1 ] ], [ C[ 0 ], yc + y1, C[ 1 ] ], [ C0[ 0 ], yc + y1, C0[ 1 ] ], [ A0[ 0 ], ya + y1, A0[ 1 ] ], [ 0, 1, 0 ], uv );
			kit.quadFacing( [ A[ 0 ], ya + y0, A[ 1 ] ], [ C[ 0 ], yc + y0, C[ 1 ] ], [ C0[ 0 ], yc + y0, C0[ 1 ] ], [ A0[ 0 ], ya + y0, A0[ 1 ] ], [ 0, - 1, 0 ], uv );
			kit.quadFacing( [ A[ 0 ], ya + y0, A[ 1 ] ], [ A0[ 0 ], ya + y0, A0[ 1 ] ], [ A0[ 0 ], ya + y1, A0[ 1 ] ], [ A[ 0 ], ya + y1, A[ 1 ] ], [ - p.ux, 0, - p.uz ], uv );

		};
		for ( const [ t0, t1 ] of [ [ BLUE_END, BEND ], [ BEND, END ] ] ) {

			band( t0, t1, - 0.22, LIFT, 0.27, WHITE );
			band( t0, t1, LIFT, LIFT + 0.1, 0.36, TILE );

		}

		{

			const roof = this.roofs;
			const toRidge = ( t ) => {

				let d = 0;
				while ( d < 9 && pointInPolygon( ...out( t, - d - 0.2 ), f.poly ) && f.roofH( ...out( t, - d - 0.2 ) ) > f.roofH( ...out( t, - d ) ) + 0.001 ) d += 0.2;
				return d;

			};
			const rows = [ BLUE_END, BEND, END ].map( ( t ) => {

				const z = out( t, 0 ), r = out( t, - toRidge( t ) );
				return { front: [ z[ 0 ], f.roofH( ...z ) + LIFT + 0.08, z[ 1 ] ], ridge: [ r[ 0 ], f.roofH( ...r ) + LIFT, r[ 1 ] ], t };

			} );
			roof.color = [ 0.74, 0.72, 0.7 ];
			roof.vdata = [ 0.71, 0.95, 0, 0 ];
			for ( let i = 0; i + 1 < rows.length; i ++ ) {

				const a = rows[ i ], b = rows[ i + 1 ], D = Math.hypot( a.ridge[ 0 ] - a.front[ 0 ], a.ridge[ 2 ] - a.front[ 2 ] );
				roof.quadFacing( a.front, b.front, b.ridge, a.ridge, [ 0, 1, 0 ], [ [ a.t, D ], [ b.t, D ], [ b.t, 0 ], [ a.t, 0 ] ] );

			}

			// its end over the blue house's roof
			const a = rows[ 0 ];
			roof.quadFacing( a.front, a.ridge, [ a.ridge[ 0 ], a.ridge[ 1 ] - LIFT, a.ridge[ 2 ] ], [ a.front[ 0 ], a.front[ 1 ] - LIFT, a.front[ 2 ] ], [ - at( BLUE_END ).ux, 0, - at( BLUE_END ).uz ], [ [ 0, 0 ], [ 3, 0 ], [ 3, 0.25 ], [ 0, 0.25 ] ] );

		}

		// the lantern on the blue house, on its bracket by the corner, a pot hanging under it (lit in Town._lanterns)
		pot( 1, 40.75, 61 );
		part( 0.96, 1.04, 40.98, 41.02, 0.45, srgbToLinear( [ 0.1, 0.1, 0.1 ] ) );
		const [ lx, lz ] = out( 1, 0.62 ), [ wx, wz ] = out( 1, 0 );
		this.blueLantern = { x: lx, z: lz, wx, wz, y: 41.1, yaw: at( 1 ).yaw };

	}

	// ORNELAS_EAST's wall: whitewashed, a yellow foot that follows the street, its top level (the garden's edge),
	// 1.7 m over the street at the corner and meeting it where the street has climbed.
	_ornelasGardenWall( list ) {

		const E = this.terrain.ornelasEast;
		if ( ! E ) return;
		this._footedWall( E.wall, E.wallTops, 0.07 );
		this._ornelasWallFace( E );
		this._gardenSteps( E );
		this._ornelasUpper( E, list );
		this._hotelFront( list );
		this._ornelasTop( list );
		// the drainpipe down the curtain just short of the wall, turning out at its foot
		const kit = this.walls, x = 59.99, z = 114.2, g = this.terrain.heightAt( x, z ), nx = 0.368, nz = 0.93;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		kit.color = srgbToLinear( [ 0.2, 0.21, 0.22 ] );
		kit.box( x, g + 1.75, z, 0.07, 3.3, 0.07, 0, 'bottom' );
		kit.box( x + nx * 0.1, g + 0.13, z + nz * 0.1, 0.09, 0.09, 0.28, Math.atan2( nx, nz ), 'bottom' );
		for ( const y of [ 1.1, 2.3, 3.3 ] ) kit.box( x - nx * 0.05, g + y, z - nz * 0.05, 0.14, 0.04, 0.14, 0 );

	}

	// what the photo (references/...-img-4389) shows on the white wall's face between its corner and the steps, t
	// metres from the corner, h up from its foot: worn plaster over a faint ledge, little lattice vents; the S R
	// panels on the marker stones
	_ornelasWallFace( E ) {

		const T = this.terrain, kit = this.walls, cx = 59.1, cz = 118.9, dx = - 0.592, dz = - 0.806, nx = 0.806, nz = - 0.592, yaw = Math.atan2( - dz, dx );
		const F = ( t ) => T.heightAt( cx + dx * t + nx * 0.4, cz + dz * t + nz * 0.4 );
		const FLAT = [ 0, 0, 0.53, 4 ], WHITE = srgbToLinear( [ 0.9, 0.89, 0.85 ] ), DARK = srgbToLinear( [ 0.07, 0.07, 0.07 ] );
		const on = ( t, y, w, h, proud, c ) => {

			kit.color = c;
			kit.vdata = FLAT;
			kit.box( cx + dx * t + nx * proud / 2, y + h / 2, cz + dz * t + nz * proud / 2, w, h, proud, yaw, 'bottom' );

		};
		// worn plaster, a fine grid of soft tones over the white (above the yellow foot): grey wear in drifts, heavier
		// toward the steps and along the old ledge 1.2 m up, whose line runs across it
		const END = 2.62, CELL = 0.07, FOOT = 0.58, ledge = 1.2;
		const smooth = valueNoise2;
		const tone = ( t, h ) => {

			const n = smooth( t * 4, h * 8 ) * 0.45 + smooth( t * 13, h * 15 ) * 0.55;
			const wear = smoothstep01( 0.42, 0.72, n + ( t / END ) * 0.12 + Math.exp( - ( ( ( h - ledge ) / 0.22 ) ** 2 ) ) * 0.14 );
			const v = 0.9 - wear * 0.11 - Math.exp( - ( ( ( h - ledge ) / 0.022 ) ** 2 ) ) * 0.14 * smooth( t * 3, 9 );
			return srgbToLinear( [ v, v * 0.985, v * 0.94 ] );

		};
		const point = ( t, h ) => [ cx + dx * t + nx * 0.008, F( t ) + h, cz + dz * t + nz * 0.008 ];
		kit.vdata = FLAT;
		const up = ( t ) => E.top - 0.07 - F( t ); // (up to where its top edge starts rounding)
		for ( let ti = 0; ti * CELL < END; ti ++ ) for ( let hi = 0; ; hi ++ ) {

			const t0 = ti * CELL, t1 = Math.min( END, t0 + CELL ), h0 = FOOT + hi * CELL;
			if ( h0 >= Math.max( up( t0 ), up( t1 ) ) - 0.01 ) break;
			const h1 = h0 + CELL, a = Math.min( h1, up( t0 ) ), b = Math.min( h1, up( t1 ) );
			const P = [ [ t0, h0 ], [ t1, h0 ], [ t1, b ], [ t0, a ] ];
			const idx = P.map( ( [ t, h ] ) => {

				kit.color = tone( t, h );
				return kit.vertex( point( t, h ), [ nx, 0, nz ], t, h );

			} );
			kit.idx.push( idx[ 0 ], idx[ 1 ], idx[ 2 ], idx[ 0 ], idx[ 2 ], idx[ 3 ] );

		}

		// the vents, seen from the photo's left to right
		for ( const [ t, h ] of [ [ 0.4, 0.71 ], [ 1.16, 1.03 ], [ 1.48, 0.66 ], [ 1.66, 0.46 ], [ 1.98, 0.8 ] ] ) {

			const y = F( t ) + h, W = 0.13, H = 0.14;
			on( t, y - H / 2, W, H, 0.012, DARK );
			for ( const k of [ - 0.5, - 0.17, 0.17, 0.5 ] ) on( t + k * W, y - H / 2, 0.012, H, 0.018, WHITE );
			for ( const k of [ - 0.5, - 0.17, 0.17, 0.5 ] ) on( t, y + k * H - 0.006, W, 0.012, 0.018, WHITE );

		}

		// S over R in white on a black panel, on each marker stone
		const FONT = { S: [ 7, 4, 7, 1, 7 ], R: [ 6, 5, 6, 5, 5 ] };
		for ( const [ x, z ] of ORNELAS_MARKERS ) {

			const g = T.heightAt( x, z ), px = 0.016;
			const part = ( u, y, w, h, proud, c ) => {

				kit.color = c;
				kit.vdata = FLAT;
				const ax = - 0.592 * u + nx * ( 0.09 + proud / 2 ), az = - 0.806 * u + nz * ( 0.09 + proud / 2 );
				kit.box( x + ax, y + h / 2, z + az, w, h, proud, yaw, 'bottom' );

			};
			part( 0, g + 0.05, 0.11, 0.2, 0.006, DARK );
			[ [ 'S', 0.155 ], [ 'R', 0.065 ] ].forEach( ( [ L, y0 ] ) => FONT[ L ].forEach( ( bits, row ) => {

				for ( let col = 0; col < 3; col ++ ) if ( bits & ( 4 >> col ) ) part( ( col - 1 ) * px, g + y0 + ( 4 - row ) * px - 0.005, px, px, 0.009, WHITE );

			} ) );

		}

	}

	// the steps up into the garden (photo references/...-img-4389): against the white wall's face, on the street's
	// side, they climb along it toward the curtain, past the wall's end, their open side showing their stepped
	// shape, to a landing. From there one low rise, painted yellow, to the garden's edge: earth and weeds behind the
	// wall's end, to the left of a whitewashed collar on a yellow base round an iron pipe, against the curtain.
	_gardenSteps( E ) {

		const T = this.terrain, kit = this.walls, cx = 59.1, cz = 118.9, dx = - 0.592, dz = - 0.806, nx = 0.806, nz = - 0.592, yaw = Math.atan2( - dz, dx );
		// t along the wall's face from its corner, o out from the face toward the street
		const P = ( t, o ) => [ cx + dx * t + nx * o, cz + dz * t + nz * o ];
		const WIDTH = 1.08, N = 5, TREAD = 0.3, START = 2.05, WALL_END = 2.62, TOP = START + TREAD * ( N - 1 ), EDGE_T = TOP + 0.38, BACK = 4.3;
		const yG = E.top - 0.3, SILL = 0.18, foot = T.heightAt( ...P( START - 0.25, WIDTH / 2 ) ) - 0.03, rise = ( yG - SILL - foot ) / N;
		const CONCRETE = srgbToLinear( [ 0.74, 0.72, 0.64 ] ), EDGE = srgbToLinear( [ 0.55, 0.53, 0.47 ] ), YELLOW = srgbToLinear( [ 0.78, 0.6, 0.2 ] ), WHITE = srgbToLinear( [ 0.88, 0.87, 0.82 ] ), IRON = srgbToLinear( [ 0.4, 0.4, 0.38 ] );
		const EARTH = srgbToLinear( [ 0.5, 0.41, 0.27 ] ), KERB = srgbToLinear( [ 0.7, 0.68, 0.6 ] ), LEAF = srgbToLinear( [ 0.27, 0.37, 0.14 ] ), LEAF2 = srgbToLinear( [ 0.18, 0.28, 0.1 ] ), TILE = srgbToLinear( [ 0.68, 0.36, 0.22 ] );
		const block = ( t0, t1, o0, o1, y0, y1, color, walk ) => {

			const [ x, z ] = P( ( t0 + t1 ) / 2, ( o0 + o1 ) / 2 );
			kit.color = color;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.box( x, ( y0 + y1 ) / 2, z, t1 - t0, y1 - y0, o1 - o0, yaw, 'bottom' );
			if ( walk !== undefined ) this.colliders.addBox( new Vector3( x, ( y0 + y1 ) / 2, z ), new Vector3( ( t1 - t0 ) / 2, ( y1 - y0 ) / 2, ( o1 - o0 ) / 2 ), yaw, { walkable: walk, tag: walk ? 'stair' : 'wall' } );

		};
		// the photo's worn concrete, baked into a fine grid laid just over a face: grey and grimy, patches of old
		// yellow paint (yellow > 0: mostly yellow, worn through to grey), and on the risers and the side, where the
		// render has come away, the brick under it
		const tone = ( t, o, h, a, b, kind, yellow ) => {

			const n = valueNoise2( t * 3.1 + o * 1.7, h * 3.1 + o * 2.3 ) * 0.6 + valueNoise2( t * 11 + o * 7, h * 11 + o * 5 ) * 0.4;
			const v = 0.56 + valueNoise2( t * 23 + o * 17, h * 23 ) * 0.08;
			let c = [ v, v * 0.97, v * 0.88 ];
			const paint = yellow ? smoothstep01( 0.3, 0.55, n ) * 0.8 : smoothstep01( 0.56, 0.74, n ) * 0.55;
			c = c.map( ( q, k ) => q + ( [ 0.64, 0.52, 0.26 ][ k ] - q ) * paint );
			const dirt = smoothstep01( 0.5, 0.8, valueNoise2( t * 6 + 3, h * 6 + o * 4 ) ) * 0.45;
			c = c.map( ( q, k ) => q + ( [ 0.32, 0.29, 0.24 ][ k ] - q ) * dirt );
			if ( kind !== 'tread' ) {

				// (mostly at the risers' open ends and low on the side)
				const where = kind === 'riser' ? smoothstep01( 0.7, 0.95, o / WIDTH ) : 1 - smoothstep01( 0.3, 0.6, h );
				const brick = smoothstep01( 0.5, 0.62, valueNoise2( t * 2.3 + o * 2.5 + 7, h * 2.6 + 1 ) ) * where * 0.85;
				if ( brick > 0 ) {

					const row = Math.floor( b / 0.066 ), mortar = b / 0.066 - row < 0.28 || ( ( a + row * 0.11 ) / 0.22 ) % 1 < 0.12;
					const bc = mortar ? [ 0.52, 0.49, 0.43 ] : [ 0.5, 0.33, 0.25 ].map( ( q ) => q * ( 0.85 + hash2( row, Math.floor( ( a + row * 0.11 ) / 0.22 ) ) * 0.25 ) );
					c = c.map( ( q, k ) => q + ( bc[ k ] - q ) * brick );

				}

			}

			return srgbToLinear( c );

		};
		// kind: 'riser' (across the steps, facing down them), 'tread' (on top), 'side' (along the open side, facing the
		// street); from ( t0, y0, o0 ), A metres along its first axis, B along its second
		const face = ( t0, y0, o0, kind, A, B, yellow = 0 ) => {

			const CELL = kind === 'tread' ? 0.045 : 0.032, nA = Math.max( 1, Math.ceil( A / CELL ) ), nB = Math.max( 1, Math.ceil( B / CELL ) );
			const pt = ( a, b ) => {

				const t = kind === 'tread' ? t0 + b : kind === 'side' ? t0 + a : t0 - 0.004;
				const o = kind === 'tread' ? o0 + a : kind === 'side' ? o0 + 0.004 : o0 + a;
				const h = kind === 'tread' ? y0 + 0.004 : y0 + b;
				return { t, o, h, p: P( t, o ) };

			};
			const normal = kind === 'tread' ? [ 0, 1, 0 ] : kind === 'side' ? [ nx, 0, nz ] : [ - dx, 0, - dz ];
			kit.vdata = [ 0, 0, 0.53, 4 ];
			for ( let i = 0; i < nA; i ++ ) for ( let j = 0; j < nB; j ++ ) {

				const ids = [ [ i, j ], [ i + 1, j ], [ i + 1, j + 1 ], [ i, j + 1 ] ].map( ( [ ia, jb ] ) => {

					const a = Math.min( A, ia * A / nA ), b = Math.min( B, jb * B / nB ), q = pt( a, b );
					kit.color = tone( q.t, q.o, q.h - foot, a, b, kind, yellow );
					return kit.vertex( [ q.p[ 0 ], q.h, q.p[ 1 ] ], normal, a, b );

				} );
				kit.idx.push( ids[ 0 ], ids[ 1 ], ids[ 2 ], ids[ 0 ], ids[ 2 ], ids[ 3 ] ); // (each axis pair turns to its normal)

			}

		};
		// the steps, the last the landing; each runs back only to the next, so that the open side shows their shape
		for ( let i = 0; i < N; i ++ ) {

			const t0 = START + TREAD * i, t1 = i < N - 1 ? t0 + TREAD + 0.01 : EDGE_T, top = foot + rise * ( i + 1 );
			block( t0, t1, 0.01, WIDTH, foot - 0.4, top, CONCRETE, true );
			// worn: the riser, the tread, the open side down to the street
			face( t0, top - rise, 0.01, 'riser', WIDTH - 0.01, rise );
			face( t0, top, 0.01, 'tread', t1 - t0, WIDTH - 0.01 );
			face( t0, foot - 0.05, WIDTH, 'side', t1 - t0, top - foot + 0.05 );

		}

		face( EDGE_T, yG - SILL, 0.01, 'riser', WIDTH - 0.01, SILL, 0.75 );
		face( EDGE_T, foot - 0.05, WIDTH + 0.01, 'side', BACK - EDGE_T, yG - foot + 0.05 );
		face( WALL_END, foot, 0.01, 'side', EDGE_T - WALL_END, yG - foot, 0.85 );
		// beside them past the wall's end the same mass holds up the garden, yellow
		block( WALL_END, EDGE_T, - 1.35, 0.01, foot - 0.4, yG, YELLOW, false );
		block( WALL_END, EDGE_T, - 1.35, 0.01, yG - 0.001, yG + 0.002, EARTH );
		// the low rise, and the garden's edge behind it
		block( EDGE_T - 0.012, EDGE_T + 0.01, 0.01, WIDTH, yG - SILL, yG, YELLOW );
		block( EDGE_T, BACK, - 1.35, WIDTH, foot - 0.4, yG, EARTH, true );
		block( EDGE_T, BACK, WIDTH - 0.001, WIDTH + 0.008, foot - 0.2, yG, CONCRETE ); // (its open side, like the steps')
		// the collar with its pipe, on its base, a thin kerb to the left of them
		block( EDGE_T + 0.1, 4.08, 0.42, WIDTH, yG, yG + 0.2, YELLOW, false );
		block( EDGE_T + 0.17, 4.05, 0.55, 1.0, yG + 0.2, yG + 0.78, WHITE );
		block( 3.87, 3.91, 0.76, 0.8, yG + 0.78, yG + 1.3, IRON );
		block( EDGE_T + 0.02, 4.1, 0.3, 0.38, yG, yG + 0.05, KERB );
		// weeds in the gap beside it, bits of tile about the wall's end and, over the wall, a small heap of them
		const r = mulberry32( 4388 );
		for ( let i = 0; i < 46; i ++ ) {

			const t = EDGE_T + 0.05 + r() * 0.58, o = - 0.22 + r() * 0.5, h = 0.05 + r() * r() * 0.28, sT = 0.005 + r() * 0.006, sO = 0.008 + r() * 0.012;
			block( t - sT, t + sT, o - sO, o + sO, yG, yG + h, r() < 0.5 ? LEAF : LEAF2 );

		}

		for ( const [ t, o, w, h ] of [ [ WALL_END + 0.22, - 0.28, 0.2, 0.05 ], [ WALL_END + 0.5, - 0.5, 0.14, 0.04 ], [ 1.55, - 0.72, 0.32, 0.34 ], [ 1.75, - 0.78, 0.26, 0.4 ], [ 1.42, - 0.8, 0.22, 0.44 ], [ 1.62, - 0.88, 0.3, 0.52 ] ] ) block( t - w / 2, t + w / 2, o - w * 0.35, o + w * 0.35, yG - 0.01, yG + h, TILE );

	}

	// up the street from the garden steps (photo references/...-img-4386): the white wall carries on along it to a
	// few stone steps by the curtain, up into the garden from its near end; a signpost in front of it; across the
	// street the two houses show it a long blank cream wall over a yellow foot
	_ornelasUpper( E, list ) {

		const T = this.terrain, kit = this.walls, W = E.upperWall, tops = E.upperTops;
		// its top's edge rounded, and at its very end, the return, the top rounding down toward the steps' top
		// (photo references/...-img-4388): a quarter ellipse DROP deep over the last RUN metres
		{

			const DROP = 0.42, RUN = 0.5, a = W.at( - 2 ), c = W.at( - 1 ), L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] ), t0 = tops.at( - 2 ), t1 = tops.at( - 1 );
			const W2 = W.slice( 0, - 1 ), tops2 = tops.slice( 0, - 1 ), u0 = Math.max( 0.05, L - RUN );
			for ( let k = 0; k <= 8; k ++ ) {

				const u = u0 + ( L - u0 ) * k / 8, x = ( u - u0 ) / ( L - u0 ), f = u / L;
				W2.push( [ a[ 0 ] + ( c[ 0 ] - a[ 0 ] ) * f, a[ 1 ] + ( c[ 1 ] - a[ 1 ] ) * f ] );
				tops2.push( t0 + ( t1 - t0 ) * f - DROP * ( 1 - Math.sqrt( Math.max( 0, 1 - x * x ) ) ) );

			}

			this._footedWall( W2, tops2, 0.07 );

		}
		// the wall turns in at its end toward the curtain (OSM's outline); the steps go up against the curtain beside
		// that return, climbing along it to a landing behind the wall in the garden. s along the curtain's face
		// (up the steps), q out from it
		const F0 = [ 19.37, 139 ], cx = 0.62, cz = - 0.78, qx = 0.78, qz = 0.63, R = W.at( - 1 );
		const P = ( sv, q ) => [ F0[ 0 ] + cx * sv + qx * q, F0[ 1 ] + cz * sv + qz * q ], yaw = Math.atan2( - cz, cx );
		const S_R = ( R[ 0 ] - F0[ 0 ] ) * cx + ( R[ 1 ] - F0[ 1 ] ) * cz, Q_R = ( R[ 0 ] - F0[ 0 ] ) * qx + ( R[ 1 ] - F0[ 1 ] ) * qz;
		const yG = tops.at( - 1 ) - 0.3, N = 5, TREAD = 0.36, S_TOP = S_R, S0 = S_TOP - TREAD * N, Q0 = 0.03, Q1 = Q_R;
		const foot = T.heightAt( ...P( S0 - 0.3, ( Q0 + Q1 ) / 2 ) ) - 0.03, rise = ( yG - foot ) / N;
		const step = ( s0, s1, q0, q1, top, v ) => {

			const [ x, z ] = P( ( s0 + s1 ) / 2, ( q0 + q1 ) / 2 );
			kit.color = srgbToLinear( [ v, v * 0.98, v * 0.9 ] );
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.box( x, ( foot - 0.4 + top ) / 2, z, s1 - s0, top - foot + 0.4, q1 - q0, yaw, 'bottom' );
			this.colliders.addBox( new Vector3( x, ( foot - 0.4 + top ) / 2, z ), new Vector3( ( s1 - s0 ) / 2, ( top - foot + 0.4 ) / 2, ( q1 - q0 ) / 2 ), yaw, { walkable: true, tag: 'stair' } );

		};
		for ( let i = 0; i < N; i ++ ) step( S0 + TREAD * i, S_TOP + 0.02, Q0, Q1, foot + rise * ( i + 1 ), 0.42 + ( ( i * 7 ) % 5 ) * 0.02 );
		// (the landing starts a hair behind the wall's return, whose face it would otherwise show through)
		step( S_TOP + 0.03, S_TOP + 1.1, Q0, Q1 + 0.4, yG, 0.44 );
		this._mossySteps( P, yaw, { N, TREAD, S0, S_TOP, Q0, Q1, foot, rise, yG } );
		// trailing stems from the garden over the wall's end (photo references/...-img-4388): down its face, and a
		// few long ones across the steps' side
		{

			const r = mulberry32( 4388 ), a = W[ 7 ], c = W[ 8 ], L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] ), ux = ( c[ 0 ] - a[ 0 ] ) / L, uz = ( c[ 1 ] - a[ 1 ] ) / L;
			const nx = uz, nz = - ux, top = tops[ 8 ];
			for ( let k = 0; k < 9; k ++ ) {

				// along the face, from just before the rounded corner back up the street
				const d = 0.02 + r() * 1.3, x = c[ 0 ] - ux * d, z = c[ 1 ] - uz * d, hang = 0.25 + r() * r() * 1.1, drift = ( r() - 0.5 ) * 0.5;
				const pts = [ [ x - nx * 0.35, top + 0.12, z - nz * 0.35 ], [ x - nx * 0.05, top + 0.06, z - nz * 0.05 ], [ x + nx * 0.04, top - 0.04, z + nz * 0.04 ] ];
				for ( let j = 1; j <= 6; j ++ ) {

					const f = j / 6, sway = Math.sin( f * 3 + k ) * 0.04;
					pts.push( [ x + nx * 0.05 + ux * ( drift * f + sway ), top - 0.04 - hang * f, z + nz * 0.05 + uz * ( drift * f + sway ) ] );

				}

				this._vine( pts, [ nx, 0, nz ], r );

			}

			for ( let k = 0; k < 3; k ++ ) {

				// long ones off the wall's end, sagging down across the steps' side to the street
				const s0 = S_TOP + 0.15 + r() * 0.2, s1 = S0 + 0.2 + r() * 0.6, y0 = tops.at( - 1 ) - 0.1, y1 = foot + 0.3 + r() * 0.3, pts = [];
				for ( let j = 0; j <= 10; j ++ ) {

					const f = j / 10, q = P( s0 + ( s1 - s0 ) * f, Q1 + 0.05 + Math.sin( f * Math.PI ) * 0.06 );
					pts.push( [ q[ 0 ], y0 + ( y1 - y0 ) * f - Math.sin( f * Math.PI ) * ( 0.15 + k * 0.08 ), q[ 1 ] ] );

				}

				const out = P( 0, 1 ), o = P( 0, 0 );
				this._vine( pts, [ out[ 0 ] - o[ 0 ], 0, out[ 1 ] - o[ 1 ] ], r );

			}

		}
		// (the signpost faces the street, square to the wall's last straight stretch before its rounded corner)
		const wu = [ W[ 7 ][ 0 ] - W[ 6 ][ 0 ], W[ 7 ][ 1 ] - W[ 6 ][ 1 ] ], wl = Math.hypot( ...wu ), wx = wu[ 0 ] / wl, wz = wu[ 1 ] / wl;
		const nx = wz, nz = - wx, signYaw = Math.atan2( - wz, wx );

		// the signpost in front of the wall
		{

			const x = 26.2, z = 138.3, g = T.heightAt( x, z );
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.color = srgbToLinear( [ 0.35, 0.36, 0.36 ] );
			kit.box( x, g + 1.15, z, 0.06, 2.3, 0.06, signYaw, 'bottom' );
			kit.color = srgbToLinear( [ 0.16, 0.18, 0.2 ] );
			kit.box( x + nx * 0.03, g + 2.05, z + nz * 0.03, 0.3, 0.32, 0.03, signYaw, 'bottom' );
			this.colliders.addBox( new Vector3( x, g + 1.15, z ), new Vector3( 0.05, 1.15, 0.05 ), 0, { walkable: false, tag: 'sign' } );

		}

		// the cream wall across the street
		const CREAM = srgbToLinear( [ 0.9, 0.84, 0.66 ] ), YELLOW = srgbToLinear( [ 0.86, 0.64, 0.2 ] );
		for ( const [ id, LINE ] of [ [ 299089845, [ [ 37.4, 141.4 ], [ 30.2, 142.1 ] ] ], [ 299090146, [ [ 30.2, 142.1 ], [ 23.3, 146.9 ] ] ] ] ) {

			const f = list.find( ( q ) => q.b.id === id );
			if ( ! f ) continue;
			const Lf = Math.hypot( LINE[ 1 ][ 0 ] - LINE[ 0 ][ 0 ], LINE[ 1 ][ 1 ] - LINE[ 0 ][ 1 ] ), { out, ground: g } = this._frontTools( f, LINE );
			const A = out( 0, 0.03 ), C = out( Lf, 0.03 ), ha = f.roofH( A[ 0 ], A[ 1 ] ), hc = f.roofH( C[ 0 ], C[ 1 ] ), n1 = out( 1, 1 ), n0 = out( 1, 0 ), want = [ n1[ 0 ] - n0[ 0 ], 0, n1[ 1 ] - n0[ 1 ] ];
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.color = CREAM;
			kit.quadFacing( [ A[ 0 ], f.base, A[ 1 ] ], [ C[ 0 ], f.base, C[ 1 ] ], [ C[ 0 ], hc, C[ 1 ] ], [ A[ 0 ], ha, A[ 1 ] ], want, [ [ 0, 0 ], [ Lf, 0 ], [ Lf, 1 ], [ 0, 1 ] ] );
			const FA = out( 0, 0.05 ), FC = out( Lf, 0.05 );
			kit.color = YELLOW;
			kit.quadFacing( [ FA[ 0 ], f.base, FA[ 1 ] ], [ FC[ 0 ], f.base, FC[ 1 ] ], [ FC[ 0 ], g( Lf ) + 0.75, FC[ 1 ] ], [ FA[ 0 ], g( 0 ) + 0.75, FA[ 1 ] ], want, [ [ 0, 0 ], [ Lf, 0 ], [ Lf, 1 ], [ 0, 1 ] ] );

		}

	}

	// up the street past the stone steps (photo references/...-img-4384): on the left one long cream front over
	// the three footprints, a slate-blue foot, two storeys of windows in stone frames, dark wooden sashes, the
	// upper tall ones opening onto curved iron balconies, small square windows between, lanterns, and under the
	// eave a red brick cornice. Laid over the walls' own procedural windows, which it covers.
	_hotelFront( list ) {

		const kit = this.walls;
		const CREAM = srgbToLinear( [ 0.93, 0.87, 0.72 ] ), FOOT = srgbToLinear( [ 0.22, 0.26, 0.33 ] ), WOOD = srgbToLinear( [ 0.22, 0.14, 0.09 ] );
		const IRON = srgbToLinear( [ 0.05, 0.05, 0.05 ] ), BRICK = srgbToLinear( [ 0.62, 0.3, 0.2 ] ), BRICK2 = srgbToLinear( [ 0.52, 0.24, 0.16 ] ), MORTAR = srgbToLinear( [ 0.86, 0.82, 0.74 ] );
		let tg = 0, bay = 0;
		for ( const [ id, LINE ] of [ [ 299090456, [ [ 20.4, 149.1 ], [ 17.2, 154.8 ] ] ], [ 299090857, [ [ 17.2, 154.8 ], [ 12, 161 ] ] ], [ 298848393, [ [ 12, 161 ], [ - 0.8, 180.4 ] ] ] ] ) {

			const f = list.find( ( q ) => q.b.id === id );
			const L = Math.hypot( LINE[ 1 ][ 0 ] - LINE[ 0 ][ 0 ], LINE[ 1 ][ 1 ] - LINE[ 0 ][ 1 ] );
			if ( ! f ) {

				tg += L;
				continue;

			}

			const { at, out, ground: g, part, opening, STONE } = this._frontTools( f, LINE );
			const eave = EAVE[ id ], n1 = out( 1, 1 ), n0 = out( 1, 0 ), want = [ n1[ 0 ] - n0[ 0 ], 0, n1[ 1 ] - n0[ 1 ] ];
			const A = out( 0, 0.03 ), C = out( L, 0.03 ), ha = f.roofH( A[ 0 ], A[ 1 ] ), hc = f.roofH( C[ 0 ], C[ 1 ] );
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.color = CREAM;
			kit.quadFacing( [ A[ 0 ], f.base, A[ 1 ] ], [ C[ 0 ], f.base, C[ 1 ] ], [ C[ 0 ], hc, C[ 1 ] ], [ A[ 0 ], ha, A[ 1 ] ], want, [ [ 0, 0 ], [ L, 0 ], [ L, 1 ], [ 0, 1 ] ] );
			// the foot, following the street in short steps
			kit.color = FOOT;
			const NF = Math.ceil( L / 0.8 );
			for ( let i = 0; i < NF; i ++ ) {

				const t0 = L * i / NF, t1 = L * ( i + 1 ) / NF, P0 = out( t0, 0.05 ), P1 = out( t1, 0.05 );
				kit.quadFacing( [ P0[ 0 ], f.base, P0[ 1 ] ], [ P1[ 0 ], f.base, P1[ 1 ] ], [ P1[ 0 ], g( t1 ) + 0.9, P1[ 1 ] ], [ P0[ 0 ], g( t0 ) + 0.9, P0[ 1 ] ], want, [ [ 0, 0 ], [ 1, 0 ], [ 1, 1 ], [ 0, 1 ] ] );

			}
			// the cornice: three courses of brick stepping out under the eave, the middle one in dentils
			part( 0, L, eave - 0.14, eave - 0.02, 0.26, BRICK );
			part( 0, L, eave - 0.17, eave - 0.14, 0.2, MORTAR );
			for ( let t = 0.05; t + 0.1 < L; t += 0.2 ) part( t, t + 0.1, eave - 0.3, eave - 0.17, 0.18, ( Math.floor( t * 5 ) % 3 ) ? BRICK : BRICK2 );
			part( 0, L, eave - 0.33, eave - 0.3, 0.12, MORTAR );
			part( 0, L, eave - 0.45, eave - 0.33, 0.08, BRICK2 );
			// the bays, one rhythm along the whole front: a tall window under a balcony, then a pair of small square ones
			const SPACE = 2.4;
			for ( let k = Math.ceil( ( tg - 1.2 ) / SPACE ); ; k ++ ) {

				const t = 1.2 + k * SPACE - tg;
				if ( t > L - 0.9 ) break;
				if ( t < 0.9 ) continue;
				const gr = g( t ), upperSill = eave - 0.75 - 2.1;
				if ( k % 2 === 1 ) {

					// a tall window below, a French window above onto its balcony
					if ( gr + 2.6 < upperSill - 0.6 ) opening( t, gr + 1.0, 0.95, 1.5, false, undefined, WOOD );
					opening( t, upperSill, 1.0, 2.1, false, undefined, WOOD );
					part( t - 0.78, t + 0.78, upperSill - 0.12, upperSill, 0.42, STONE );
					this._ironBalcony( at, out, t, upperSill, 1.3, 0.9, IRON );

				} else {

					if ( gr + 2.2 < upperSill - 0.6 ) opening( t, gr + 1.65, 0.5, 0.5, false, undefined, WOOD );
					opening( t, eave - 2.05, 0.55, 0.55, false, undefined, WOOD );
					// now and then a lantern on its bracket between the ground floor windows
					if ( bay ++ % 3 === 1 ) {

						const y = Math.max( gr + 2.6, gr + 1.65 + 0.8 );
						// the bracket out from a small plate, the lantern hanging from it: a cap, glass, a frame
						part( t - 0.05, t + 0.05, y + 0.3, y + 0.5, 0.03, IRON );
						part( t - 0.015, t + 0.015, y + 0.42, y + 0.45, 0.42, IRON );
						const [ lx, lz ] = out( t, 0.34 ), yaw = at( t ).yaw;
						kit.color = IRON;
						kit.box( lx, y + 0.34, lz, 0.2, 0.05, 0.2, yaw, '' );
						kit.box( lx, y + 0.02, lz, 0.16, 0.04, 0.16, yaw, '' );
						kit.color = srgbToLinear( [ 0.86, 0.8, 0.6 ] );
						kit.box( lx, y + 0.18, lz, 0.14, 0.28, 0.14, yaw, '' );
						kit.color = IRON;
						for ( const [ dx, dz ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) {

							const p = at( t ), cx = lx + ( p.ux * dx + p.nx * dz ) * 0.075, cz = lz + ( p.uz * dx + p.nz * dz ) * 0.075;
							kit.box( cx, y + 0.18, cz, 0.018, 0.3, 0.018, yaw, '' );

						}

					}

				}

			}

			tg += L;

		}

	}

	// near the top of Rua Dom João de Ornelas (photo references/...-img-4383): the whitewashed wall over a yellow
	// foot that leaves the curtain tall, curves down and runs on along the street to the house's corner, old
	// whitewash flaking off its tall end; a no-entry sign before it and the pousadas' board on the curtain; up
	// the street a line of white slabs, a line of bigger round stones, a drain cover; stone bollards on its left
	_ornelasTop( list ) {

		const E = this.terrain.ornelasEast, T = this.terrain, kit = this.walls;
		if ( ! E?.topWall ) return;
		const FLAT = [ 0, 0, 0.53, 4 ], r = mulberry32( 4383 );
		// the wall: subdivided, its top high from the curtain to the bend, then curving down to the house
		const W0 = E.topWall, W = [], tops = [];
		let total = 0;
		const segL = [];
		for ( let i = 0; i + 1 < W0.length; i ++ ) segL.push( Math.hypot( W0[ i + 1 ][ 0 ] - W0[ i ][ 0 ], W0[ i + 1 ][ 1 ] - W0[ i ][ 1 ] ) );
		total = segL.reduce( ( a, b ) => a + b, 0 );
		let acc = 0;
		for ( let i = 0; i + 1 < W0.length; i ++ ) {

			const n = Math.max( 2, Math.ceil( segL[ i ] / 0.4 ) ), a = W0[ i ], c = W0[ i + 1 ];
			const ux = ( c[ 0 ] - a[ 0 ] ) / segL[ i ], uz = ( c[ 1 ] - a[ 1 ] ) / segL[ i ];
			for ( let k = i === 0 ? 0 : 1; k <= n; k ++ ) {

				const t = segL[ i ] * k / n, q = [ a[ 0 ] + ux * t, a[ 1 ] + uz * t ], sAll = ( acc + t ) / total;
				W.push( q );
				const g = T.heightAt( q[ 0 ] + uz * 0.6, q[ 1 ] - ux * 0.6 );
				tops.push( g + 1.95 + 1.5 * ( 1 - smoothstep01( 0.4, 0.72, sAll ) ) );

			}

			acc += segL[ i ];

		}

		this._footedWall( W, tops, 0.07 );
		// the old whitewash come away from its tall end in dark patches, the stone showing
		{

			const a = W0[ 0 ], c = W0[ 1 ], L = segL[ 0 ], ux = ( c[ 0 ] - a[ 0 ] ) / L, uz = ( c[ 1 ] - a[ 1 ] ) / L, nx = uz, nz = - ux;
			const STONE = [ [ 0.55, 0.52, 0.45 ], [ 0.62, 0.58, 0.5 ], [ 0.48, 0.46, 0.4 ] ].map( srgbToLinear );
			kit.vdata = FLAT;
			for ( const [ t0, h0, rad ] of [ [ 0.6, 1.35, 0.26 ], [ 1.05, 1.0, 0.16 ], [ 0.3, 0.85, 0.12 ], [ 0.85, 1.8, 0.12 ], [ 0.35, 1.95, 0.1 ] ] ) {

				const g = T.heightAt( a[ 0 ] + ux * t0 + nx * 0.6, a[ 1 ] + uz * t0 + nz * 0.6 ), N = 14;
				const R = Array.from( { length: N }, () => rad * ( 0.55 + r() * 0.6 ) );
				const P = ( k ) => {

					const ang = k / N * Math.PI * 2, rr = R[ k % N ];
					const t = t0 + Math.cos( ang ) * rr * 1.3, h = h0 + Math.sin( ang ) * rr * 0.75;
					return [ a[ 0 ] + ux * t + nx * 0.006, g + h, a[ 1 ] + uz * t + nz * 0.006 ];

				};
				const cP = [ a[ 0 ] + ux * t0 + nx * 0.006, g + h0, a[ 1 ] + uz * t0 + nz * 0.006 ];
				kit.color = STONE[ Math.floor( r() * 3 ) ];
				for ( let k = 0; k < N; k ++ ) kit.quadFacing( cP, P( k ), P( k + 1 ), P( k + 1 ), [ nx, 0, nz ] );

			}

		}

		// the tall house behind it: its narrow gable end over the wall, two small windows one above the other; its
		// front up the street plain over the yellow foot, small windows in stone frames, pots under the upper
		// ones, lanterns between
		{

			const f = list.find( ( q ) => q.b.id === 299072134 );
			if ( f ) {

				const eave = this.buildings.find( ( q ) => q.id === 299072134 )?.eave ?? f.roofH( - 37, 229 );
				const WHITE = srgbToLinear( [ 0.92, 0.91, 0.87 ] ), YELLOW = srgbToLinear( [ 0.86, 0.66, 0.2 ] ), IRON = srgbToLinear( [ 0.06, 0.06, 0.06 ] );
				for ( const [ LINE, gable ] of [ [ [ [ - 38.7, 223.96 ], [ - 35.3, 225.4 ] ], true ], [ [ [ - 35.3, 225.4 ], [ - 38.2, 234.7 ] ], false ] ] ) {

					let L = 0;
					for ( let i = 0; i + 1 < LINE.length; i ++ ) L += Math.hypot( LINE[ i + 1 ][ 0 ] - LINE[ i ][ 0 ], LINE[ i + 1 ][ 1 ] - LINE[ i ][ 1 ] );
					const { at, out, ground: g, part, opening, pot } = this._frontTools( f, LINE );
					kit.vdata = FLAT;
					kit.color = WHITE;
					// (the plaster in pieces, one per side of the line)
					for ( let i = 0, t0 = 0; i + 1 < LINE.length; i ++ ) {

						const t1 = t0 + Math.hypot( LINE[ i + 1 ][ 0 ] - LINE[ i ][ 0 ], LINE[ i + 1 ][ 1 ] - LINE[ i ][ 1 ] );
						const A = out( t0 + 0.001, 0.03 ), C = out( t1 - 0.001, 0.03 ), ha = f.roofH( A[ 0 ], A[ 1 ] ), hc = f.roofH( C[ 0 ], C[ 1 ] ), m = ( t0 + t1 ) / 2, n1 = out( m, 1 ), n0 = out( m, 0 );
						kit.quadFacing( [ A[ 0 ], f.base, A[ 1 ] ], [ C[ 0 ], f.base, C[ 1 ] ], [ C[ 0 ], hc, C[ 1 ] ], [ A[ 0 ], ha, A[ 1 ] ], [ n1[ 0 ] - n0[ 0 ], 0, n1[ 1 ] - n0[ 1 ] ] );
						t0 = t1;

					}

					const n1 = out( L - 0.5, 1 ), n0 = out( L - 0.5, 0 ), want = [ n1[ 0 ] - n0[ 0 ], 0, n1[ 1 ] - n0[ 1 ] ];
					if ( gable ) {

						opening( L * 0.5, eave - 1.2, 0.5, 0.62, false );
						opening( L * 0.5, eave - 3.1, 0.5, 0.62, false );
						continue;

					}

					const NF = Math.ceil( L / 0.8 );
					kit.color = YELLOW;
					for ( let i = 0; i < NF; i ++ ) {

						const t0 = L * i / NF, t1 = L * ( i + 1 ) / NF, P0 = out( t0, 0.05 ), P1 = out( t1, 0.05 );
						kit.quadFacing( [ P0[ 0 ], f.base, P0[ 1 ] ], [ P1[ 0 ], f.base, P1[ 1 ] ], [ P1[ 0 ], g( t1 ) + 0.75, P1[ 1 ] ], [ P0[ 0 ], g( t0 ) + 0.75, P0[ 1 ] ], want );

					}

					for ( let t = 1.6, k = 0; t < L - 0.6; t += 2.3, k ++ ) {

						opening( t, eave - 1.3, 0.55, 0.65, false );
						opening( t, eave - 3.3, 0.55, 0.65, false );
						pot( t, eave - 3.4, 7 + k );
						if ( k % 2 === 0 ) pot( t, eave - 1.4, 11 + k );
						if ( k % 2 === 1 ) {

							// a lantern on its bracket
							const y = g( t ) + 2.9, [ lx, lz ] = out( t, 0.32 ), yaw = at( t ).yaw;
							part( t - 0.015, t + 0.015, y + 0.36, y + 0.39, 0.38, IRON );
							kit.color = IRON;
							kit.box( lx, y + 0.3, lz, 0.18, 0.05, 0.18, yaw, '' );
							kit.color = srgbToLinear( [ 0.86, 0.8, 0.6 ] );
							kit.box( lx, y + 0.15, lz, 0.13, 0.24, 0.13, yaw, '' );

						}

					}

				}

			}

		}

		// the no-entry sign before the wall, turned down the street
		{

			const x = - 32.8, z = 220.6, g = T.heightAt( x, z ), fx = 0.54, fz = - 0.84, yaw = Math.atan2( fx, fz );
			kit.vdata = FLAT;
			kit.color = srgbToLinear( [ 0.55, 0.56, 0.57 ] );
			kit.box( x, g + 0.92, z, 0.05, 1.84, 0.05, 0, 'bottom' );
			this.colliders.addBox( new Vector3( x, g + 0.92, z ), new Vector3( 0.04, 0.92, 0.04 ), 0, { walkable: false, tag: 'sign' } );
			// (a disc of thin boxes, red, the white bar across it; the small plate under it)
			const sx = Math.cos( yaw ), sz = - Math.sin( yaw ), yD = g + 1.55, o = 0.04; // (as low as the photo's)
			for ( let k = - 6; k <= 6; k ++ ) {

				const h = 0.3 * Math.sqrt( Math.max( 0, 1 - ( k / 6.5 ) ** 2 ) ) * 2;
				kit.color = srgbToLinear( [ 0.72, 0.08, 0.08 ] );
				kit.box( x + fx * o + sx * k * 0.046, yD, z + fz * o + sz * k * 0.046, 0.047, h, 0.012, yaw, '' );

			}

			kit.color = srgbToLinear( [ 0.93, 0.93, 0.92 ] );
			kit.box( x + fx * ( o + 0.01 ), yD, z + fz * ( o + 0.01 ), 0.42, 0.09, 0.006, yaw, '' );
			kit.box( x + fx * o, g + 1.05, z + fz * o, 0.26, 0.33, 0.012, yaw, '' );
			kit.color = srgbToLinear( [ 0.1, 0.1, 0.1 ] );
			for ( let k = 0; k < 5; k ++ ) kit.box( x + fx * ( o + 0.008 ), g + 1.15 - k * 0.055, z + fz * ( o + 0.008 ), 0.18 - ( k % 2 ) * 0.04, 0.018, 0.004, yaw, '' );

		}

		// the pousadas' board on the curtain, just before the wall leaves it: white, lines of black lettering,
		// an arrow under them
		{

			const F = E.curtainFoot, a = F.at( - 2 ), c = F.at( - 1 ), L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] ), ux = ( c[ 0 ] - a[ 0 ] ) / L, uz = ( c[ 1 ] - a[ 1 ] ) / L;
			const nx = uz, nz = - ux, t = L - 1.6, x = a[ 0 ] + ux * t + nx * 0.03, z = a[ 1 ] + uz * t + nz * 0.03, g = T.heightAt( x + nx, z + nz ), yaw = Math.atan2( - uz, ux );
			kit.vdata = FLAT;
			kit.color = srgbToLinear( [ 0.92, 0.92, 0.9 ] );
			kit.box( x, g + 2.55, z, 1.3, 0.9, 0.04, yaw, '' );
			kit.color = srgbToLinear( [ 0.08, 0.08, 0.08 ] );
			for ( let k = 0; k < 4; k ++ ) kit.box( x + nx * 0.025 + ux * 0.08, g + 2.88 - k * 0.13, z + nz * 0.025 + uz * 0.08, [ 0.55, 0.85, 0.55, 0.75 ][ k ], 0.06, 0.01, yaw, '' );
			kit.box( x + nx * 0.025 + ux * 0.1, g + 2.28, z + nz * 0.025 + uz * 0.1, 0.5, 0.07, 0.01, yaw, '' );

		}

		// up the street: the line of white slabs, the line of round stones beside it, a drain cover; bollards
		// (topStreet, then on up the street's OSM line to where it meets Rua Porta da Vila)
		const S = [ ...E.topStreet, [ - 39.1, 245.5 ], [ - 42.7, 253 ], [ - 46.7, 261.2 ], [ - 50, 265.5 ], [ - 53, 269.2 ] ], cum = [ 0 ];
		for ( let i = 0; i + 1 < S.length; i ++ ) cum.push( cum[ i ] + Math.hypot( S[ i + 1 ][ 0 ] - S[ i ][ 0 ], S[ i + 1 ][ 1 ] - S[ i ][ 1 ] ) );
		const along = ( d, side ) => {

			let i = 0;
			while ( i + 2 < S.length && d > cum[ i + 1 ] ) i ++;
			const L = cum[ i + 1 ] - cum[ i ], ux = ( S[ i + 1 ][ 0 ] - S[ i ][ 0 ] ) / L, uz = ( S[ i + 1 ][ 1 ] - S[ i ][ 1 ] ) / L, t = d - cum[ i ];
			// side: + toward the square (east), - toward the curtain
			return { x: S[ i ][ 0 ] + ux * t + uz * side, z: S[ i ][ 1 ] + uz * t - ux * side, ux, uz };

		};
		const flat = ( p, hu, hs, lift, color ) => {

			// a thin flat piece lying on the ground: hu half along, hs half across
			const C = [ [ - hu, - hs ], [ hu, - hs ], [ hu, hs ], [ - hu, hs ] ].map( ( [ a, b ] ) => {

				const x = p.x + p.ux * a + p.uz * b, z = p.z + p.uz * a - p.ux * b;
				return [ x, T.heightAt( x, z ) + lift, z ];

			} );
			kit.color = color;
			kit.quadFacing( C[ 0 ], C[ 1 ], C[ 2 ], C[ 3 ], [ 0, 1, 0 ] );
			for ( let k = 0; k < 4; k ++ ) {

				const A = C[ k ], B = C[ ( k + 1 ) % 4 ], mx = ( A[ 0 ] + B[ 0 ] ) / 2 - p.x, mz = ( A[ 2 ] + B[ 2 ] ) / 2 - p.z;
				kit.quadFacing( [ A[ 0 ], A[ 1 ] - lift - 0.03, A[ 2 ] ], [ B[ 0 ], B[ 1 ] - lift - 0.03, B[ 2 ] ], B, A, [ mx, 0, mz ] );

			}

		};
		kit.vdata = FLAT;
		// the slabs from about where the photo was taken to the junction with Rua Porta da Vila
		for ( let d = 15; d < cum.at( - 1 ) - 1.5; ) {

			const len = 0.85 + r() * 0.3, v = 0.74 + r() * 0.08;
			flat( along( d + len / 2, 0.3 ), len / 2 - 0.012, 0.28, 0.02, srgbToLinear( [ v, v * 0.99, v * 0.95 ] ) );
			d += len;

		}

		for ( let d = 12; d < 30; d += 0.19 + r() * 0.05 ) {

			const v = 0.5 + r() * 0.16;
			flat( along( d, - 1.15 + ( r() - 0.5 ) * 0.06 ), 0.08 + r() * 0.02, 0.07 + r() * 0.02, 0.025, srgbToLinear( [ v, v * 0.98, v * 0.93 ] ) );

		}

		flat( along( 21.8, - 0.4 ), 0.4, 0.4, 0.012, srgbToLinear( [ 0.3, 0.29, 0.27 ] ) );
		// the stone bollards at the top, on the square's edge, in two rows with a gap between them for people to
		// walk through, a chain hanging in a wide U between each two (about three or four strides apart)
		const IRON = srgbToLinear( [ 0.07, 0.07, 0.07 ] ), LIME = srgbToLinear( [ 0.82, 0.8, 0.74 ] );
		for ( const [ A, B, n ] of [ [ [ - 35.79, 246.82 ], [ - 41.95, 260.19 ], 7 ], [ [ - 43.32, 262.85 ], [ - 34.11, 264.57 ], 5 ] ] ) {

			const tops = [];
			for ( let i = 0; i < n; i ++ ) {

				const f = i / ( n - 1 ), x = A[ 0 ] + ( B[ 0 ] - A[ 0 ] ) * f, z = A[ 1 ] + ( B[ 1 ] - A[ 1 ] ) * f, g = T.heightAt( x, z ), yaw = Math.atan2( - ( B[ 1 ] - A[ 1 ] ), B[ 0 ] - A[ 0 ] );
				kit.color = LIME;
				kit.box( x, g + 0.3, z, 0.24, 0.65, 0.24, yaw, 'bottom' );
				kit.box( x, g + 0.65, z, 0.18, 0.07, 0.18, yaw, 'bottom' );
				this.colliders.addBox( new Vector3( x, g + 0.35, z ), new Vector3( 0.12, 0.35, 0.12 ), 0, { walkable: false, tag: 'bollard' } );
				tops.push( [ x, g + 0.56, z ] );

			}

			kit.color = IRON;
			for ( let i = 0; i + 1 < tops.length; i ++ ) {

				const P = tops[ i ], Q = tops[ i + 1 ], K = 16, yaw = Math.atan2( - ( Q[ 2 ] - P[ 2 ] ), Q[ 0 ] - P[ 0 ] ), L = Math.hypot( Q[ 0 ] - P[ 0 ], Q[ 2 ] - P[ 2 ] );
				for ( let k = 0; k < K; k ++ ) {

					const f = ( k + 0.5 ) / K, y = P[ 1 ] + ( Q[ 1 ] - P[ 1 ] ) * f - 0.38 * 4 * f * ( 1 - f );
					kit.box( P[ 0 ] + ( Q[ 0 ] - P[ 0 ] ) * f, y, P[ 2 ] + ( Q[ 2 ] - P[ 2 ] ) * f, L / K + 0.01, 0.025, 0.025, yaw, '' );

				}

			}

		}

	}

	// a curved iron balcony guard in front of a French window: balusters bellying out, rails top and bottom
	_ironBalcony( at, out, t, y0, W, H, IRON ) {

		const kit = this.walls, yaw = at( t ).yaw, belly = ( h ) => 0.1 + 0.2 * Math.sin( Math.PI * Math.min( 1, h / H ) * 0.85 );
		const piece = ( tt, y, d, w, h, dep ) => {

			const [ x, z ] = out( tt, d );
			kit.box( x, y + h / 2, z, w, h, dep, yaw, '' );

		};
		kit.color = IRON;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		const N = 9, SEG = 7;
		for ( let i = 0; i < N; i ++ ) {

			const tt = t - W / 2 + W * i / ( N - 1 ), end = i === 0 || i === N - 1;
			for ( let j = 0; j < SEG; j ++ ) {

				const h0 = H * j / SEG, h1 = H * ( j + 1 ) / SEG, d = end ? 0.06 : ( belly( h0 ) + belly( h1 ) ) / 2;
				piece( tt, y0 + h0, d, 0.018, h1 - h0 + 0.01, end ? 0.12 : 0.02 );

			}

		}

		// the rails, and a scroll of bars across the belly
		for ( const h of [ 0.02, 0.45, H - 0.02 ] ) piece( t, y0 + h - 0.015, belly( h ), W, 0.03, 0.025 );

	}

	// a trailing stem through pts (x, y, z), its leaves on it, all facing roughly `face`
	_vine( pts, face, r ) {

		const kit = this.walls, STEM = srgbToLinear( [ 0.3, 0.27, 0.18 ] ), LEAVES = [ [ 0.2, 0.3, 0.11 ], [ 0.14, 0.23, 0.08 ], [ 0.27, 0.36, 0.14 ] ].map( srgbToLinear );
		const want = [ face[ 0 ] + 0.001, 0.35, face[ 2 ] ];
		kit.vdata = [ 0, 0, 0.53, 4 ];
		const cross = ( a, b ) => [ a[ 1 ] * b[ 2 ] - a[ 2 ] * b[ 1 ], a[ 2 ] * b[ 0 ] - a[ 0 ] * b[ 2 ], a[ 0 ] * b[ 1 ] - a[ 1 ] * b[ 0 ] ];
		const unit = ( v ) => { const l = Math.hypot( ...v ) || 1; return v.map( ( q ) => q / l ); };
		for ( let i = 0; i + 1 < pts.length; i ++ ) {

			const p0 = pts[ i ], p1 = pts[ i + 1 ], dir = unit( p1.map( ( q, k ) => q - p0[ k ] ) ), side = unit( cross( dir, face ) ).map( ( q ) => q * 0.005 );
			kit.color = STEM;
			kit.quadFacing( p0.map( ( q, k ) => q - side[ k ] ), p1.map( ( q, k ) => q - side[ k ] ), p1.map( ( q, k ) => q + side[ k ] ), p0.map( ( q, k ) => q + side[ k ] ), want );
			// leaves in pairs along it, small and pointed, a few missing
			const seg = Math.hypot( ...p1.map( ( q, k ) => q - p0[ k ] ) );
			for ( let t = r() * 0.06; t < seg; t += 0.05 + r() * 0.04 ) {

				if ( r() < 0.2 ) continue;
				const c = p0.map( ( q, k ) => q + dir[ k ] * t ), lean = r() < 0.5 ? - 1 : 1, len = 0.03 + r() * 0.03, wid = len * 0.45;
				const along = unit( dir.map( ( q, k ) => q * 0.5 + side[ k ] * 200 * lean + ( k === 1 ? - 0.3 : 0 ) ) );
				const across = unit( cross( along, face ) ), tip = c.map( ( q, k ) => q + along[ k ] * len ), mid = c.map( ( q, k ) => q + along[ k ] * len * 0.45 );
				kit.color = LEAVES[ Math.floor( r() * 3 ) ];
				kit.quadFacing( c, mid.map( ( q, k ) => q + across[ k ] * wid ), tip, mid.map( ( q, k ) => q - across[ k ] * wid ), want );

			}

		}

	}

	// the stone steps by the curtain worn like the photo's: pale, sandy treads rubbed lighter down the middle, risers
	// dark with grime and specked with lichen, moss in the corners and along the curtain's foot, a few weeds. A fine
	// grid of vertex colours laid just over each face; s up the steps, q out from the curtain (P maps them)
	_mossySteps( P, yaw, { N, TREAD, S0, S_TOP, Q0, Q1, foot, rise, yG } ) {

		const kit = this.walls, W = Q1 - Q0;
		const mix = ( c, d, k ) => c.map( ( q, i ) => q + ( d[ i ] - q ) * k );
		const MOSS = [ 0.3, 0.35, 0.15 ], MOSS2 = [ 0.21, 0.27, 0.11 ];
		// back: metres to the riser behind (treads), up: height above the step below (risers and side)
		const tone = ( s, q, h, kind, back, up ) => {

			const n = valueNoise2( s * 3.3 + q * 1.3, h * 3.3 + q * 2.1 ) * 0.6 + valueNoise2( s * 12 + q * 9, h * 12 + q * 4 ) * 0.4;
			const fine = valueNoise2( s * 31 + q * 23, h * 29 + q * 7 ) * 0.1 - 0.05;
			let c;
			if ( kind === 'tread' ) {

				// sandy stone, rubbed paler where feet go, greyer to the sides
				const worn = Math.exp( - ( ( q - Q0 - W * 0.55 ) ** 2 ) / ( 2 * ( W * 0.22 ) ** 2 ) ) * smoothstep01( 0.02, 0.12, back );
				c = mix( [ 0.6, 0.56, 0.47 ], [ 0.76, 0.7, 0.58 ], worn * 0.8 + n * 0.3 );
				// a dark line where the tread meets the riser behind it
				c = mix( c, [ 0.3, 0.29, 0.25 ], ( 1 - smoothstep01( 0, 0.05, back ) ) * 0.7 );

			} else if ( kind === 'side' ) {

				// the open side whitewashed like the wall it turns from, over the same yellow foot, both grimy and
				// worn (photo references/...-img-4388)
				c = mix( [ 0.86, 0.85, 0.8 ], [ 0.6, 0.59, 0.55 ], smoothstep01( 0.45, 0.85, n ) * 0.7 );
				const barH = 0.6 + ( valueNoise2( s * 4, 1.7 ) - 0.5 ) * 0.04;
				const ochre = mix( [ 0.8, 0.6, 0.2 ], [ 0.62, 0.5, 0.26 ], smoothstep01( 0.4, 0.8, n ) );
				c = mix( c, ochre, 1 - smoothstep01( barH - 0.01, barH + 0.01, h ) );
				c = mix( c, [ 0.36, 0.34, 0.3 ], ( 1 - smoothstep01( 0.02, 0.2, h ) ) * 0.5 );
				return srgbToLinear( c.map( ( q ) => Math.max( 0, q + fine * 0.5 ) ) );

			} else {

				// risers in shade and grime: dark grey, streaked downward, lighter where the nosing has worn
				c = mix( [ 0.4, 0.39, 0.35 ], [ 0.29, 0.29, 0.26 ], smoothstep01( 0.3, 0.8, valueNoise2( s * 2 + q * 7, h * 0.8 ) ) );
				c = mix( c, [ 0.62, 0.58, 0.5 ], smoothstep01( 0.7, 1, up / rise ) * 0.5 );
				// lichen: small pale specks
				const L = valueNoise2( s * 26 + q * 23, h * 26 + q * 11 );
				c = mix( c, [ 0.58, 0.6, 0.5 ], smoothstep01( 0.8, 0.9, L ) * 0.45 );

			}

			// moss: thick at the curtain's foot, in the corners at the back of each tread and the bottom of each
			// riser, in patches elsewhere
			const curtain = 1 - smoothstep01( 0.04, 0.32, q - Q0 );
			const corner = kind === 'tread' ? 1 - smoothstep01( 0, 0.08, back ) : 1 - smoothstep01( 0, 0.07, up );
			const m = smoothstep01( 0.36, 0.58, n + curtain * 0.4 + corner * 0.3 ) * ( 0.35 + curtain * 0.6 + corner * 0.5 );
			c = mix( c, valueNoise2( s * 19, q * 19 + h * 7 ) > 0.5 ? MOSS : MOSS2, Math.min( 0.95, m ) );
			return srgbToLinear( c.map( ( q ) => Math.max( 0, q + fine ) ) );

		};
		// one face: from ( s0, y0, q0 ), A metres along its first axis, B along its second (tread: q then s; riser:
		// q then up; side: s then up). The axis pairs turn to the faces' normals as in the garden steps
		const face = ( s0, y0, q0, kind, A, B, back0 = 0 ) => {

			const CELL = 0.035, nA = Math.max( 1, Math.ceil( A / CELL ) ), nB = Math.max( 1, Math.ceil( B / CELL ) );
			const o = P( 0, 0 ), u = P( 1, 0 ), v = P( 0, 1 );
			const normal = kind === 'tread' ? [ 0, 1, 0 ] : kind === 'side' ? [ v[ 0 ] - o[ 0 ], 0, v[ 1 ] - o[ 1 ] ] : [ o[ 0 ] - u[ 0 ], 0, o[ 1 ] - u[ 1 ] ];
			kit.vdata = [ 0, 0, 0.53, 4 ];
			const vert = ( ia, jb ) => {

				const a = Math.min( A, ia * A / nA ), b = Math.min( B, jb * B / nB );
				const s = kind === 'tread' ? s0 + b : kind === 'side' ? s0 + a : s0 - 0.004;
				const q = kind === 'tread' ? q0 + a : kind === 'side' ? q0 + 0.004 : q0 + a;
				const h = kind === 'tread' ? y0 + 0.004 : y0 + b;
				kit.color = tone( s, q, h - foot, kind, kind === 'tread' ? back0 - b : 0, kind === 'tread' ? 0 : b );
				const p = P( s, q );
				return kit.vertex( [ p[ 0 ], h, p[ 1 ] ], normal, a, b );

			};

			for ( let i = 0; i < nA; i ++ ) for ( let j = 0; j < nB; j ++ ) {

				const ids = [ vert( i, j ), vert( i + 1, j ), vert( i + 1, j + 1 ), vert( i, j + 1 ) ];
				kit.idx.push( ids[ 0 ], ids[ 1 ], ids[ 2 ], ids[ 0 ], ids[ 2 ], ids[ 3 ] );

			}

		};
		for ( let i = 0; i < N; i ++ ) {

			const s0 = S0 + TREAD * i, s1 = s0 + TREAD, top = foot + rise * ( i + 1 );
			face( s0, top - rise, Q0, 'riser', W, rise );
			// (the last runs on into the landing, with no riser behind it)
			face( s0, top, Q0, 'tread', W, i < N - 1 ? TREAD : TREAD + 0.6, i < N - 1 ? TREAD : 9 );
			// the open side, stepped like the treads, down to the street
			face( s0, foot - 0.05, Q1, 'side', ( i < N - 1 ? s1 : S_TOP ) - s0, top - foot + 0.05 );

		}

		// weeds: along the curtain's foot up the steps and a tuft at the top corner
		const r = mulberry32( 4386 ), LEAF = srgbToLinear( [ 0.22, 0.3, 0.12 ] ), LEAF2 = srgbToLinear( [ 0.15, 0.22, 0.08 ] );
		const blade = ( s, q, y, h ) => {

			const [ x, z ] = P( s, q ), ws = 0.0025 + r() * 0.003, wq = 0.004 + r() * 0.005;
			kit.color = r() < 0.5 ? LEAF : LEAF2;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.box( x, y + h / 2, z, ws * 2, h, wq * 2, yaw, 'bottom' );

		};
		for ( let i = 0; i < 40; i ++ ) {

			const k = Math.floor( r() * N ), s = S0 + TREAD * k + 0.02 + r() * ( TREAD - 0.04 );
			blade( s, Q0 + 0.03 + r() * r() * 0.16, foot + rise * ( k + 1 ), 0.03 + r() * r() * 0.12 );

		}

		for ( let i = 0; i < 18; i ++ ) blade( S_TOP + 0.03 + r() * 0.3, Q0 + 0.03 + r() * 0.25, yG, 0.05 + r() * r() * 0.2 );
		// and in the street at the bottom step's foot, by the curtain
		for ( let i = 0; i < 12; i ++ ) blade( S0 - 0.04 - r() * 0.2, Q0 + 0.03 + r() * 0.3, foot + 0.02, 0.04 + r() * 0.12 );

	}

	// a whitewashed wall along pts, its outside on the left going along (x, z), a yellow foot following the
	// ground, its top level
	// round > 0: the top's outer edge rounded to that radius (and the ends to match)
	_footedWall( wall, tops, round = 0 ) {

		const T = this.terrain, kit = this.walls, TH = 0.6, topAt = ( i ) => Array.isArray( tops ) ? tops[ i ] : tops;
		const ARC = round > 0 ? [ 0, 1, 2, 3, 4 ].map( ( k ) => k / 4 * Math.PI / 2 ) : [];
		// the rounded edge's profile under a top t: d in from the face, y
		const arcAt = ( t, th ) => [ round * ( 1 - Math.cos( th ) ), t - round + round * Math.sin( th ) ];
		kit.color = srgbToLinear( [ 0.88, 0.66, 0.2 ] );
		for ( let i = 0; i + 1 < wall.length; i ++ ) {

			const a = wall[ i ], c = wall[ i + 1 ], L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] ), ta = topAt( i ), tc = topAt( i + 1 );
			const ux = ( c[ 0 ] - a[ 0 ] ) / L, uz = ( c[ 1 ] - a[ 1 ] ) / L;
			// outward, the street's side
			const nx = uz, nz = - ux;
			const ga = T.heightAt( a[ 0 ] + nx * 0.4, a[ 1 ] + nz * 0.4 ), gc = T.heightAt( c[ 0 ] + nx * 0.4, c[ 1 ] + nz * 0.4 ), g = Math.min( ga, gc ), base = g - 0.8;
			const slope = Math.max( - 0.95, Math.min( 0.95, ( gc - ga ) / L ) );
			const p = ( q, d ) => [ q[ 0 ] - nx * d, q[ 1 ] - nz * d ];
			const B = [ p( a, TH ), p( c, TH ) ];
			kit.vdata = [ L, 1, 0.073, slope * 0.4 ];
			kit.quadFacing( [ a[ 0 ], base, a[ 1 ] ], [ c[ 0 ], base, c[ 1 ] ], [ c[ 0 ], tc - round, c[ 1 ] ], [ a[ 0 ], ta - round, a[ 1 ] ], [ nx, 0, nz ],
				[ [ 0, base - g ], [ L, base - g ], [ L, tc - round - g ], [ 0, ta - round - g ] ] );
			// its back and top, white (well above the foot); its ends
			kit.vdata = [ L, 1, 0.073, 0 ];
			kit.quadFacing( [ B[ 0 ][ 0 ], base, B[ 0 ][ 1 ] ], [ B[ 1 ][ 0 ], base, B[ 1 ][ 1 ] ], [ B[ 1 ][ 0 ], tc, B[ 1 ][ 1 ] ], [ B[ 0 ][ 0 ], ta, B[ 0 ][ 1 ] ], [ - nx, 0, - nz ],
				[ [ 0, 3 ], [ L, 3 ], [ L, 5 ], [ 0, 5 ] ] );
			const R0 = p( a, round ), R1 = p( c, round );
			kit.quadFacing( [ R0[ 0 ], ta, R0[ 1 ] ], [ R1[ 0 ], tc, R1[ 1 ] ], [ B[ 1 ][ 0 ], tc, B[ 1 ][ 1 ] ], [ B[ 0 ][ 0 ], ta, B[ 0 ][ 1 ] ], [ 0, 1, 0 ],
				[ [ 0, 5 ], [ L, 5 ], [ L, 5.6 ], [ 0, 5.6 ] ] );
			for ( let k = 0; k + 1 < ARC.length; k ++ ) {

				const [ d0, ya0 ] = arcAt( ta, ARC[ k ] ), [ d1, ya1 ] = arcAt( ta, ARC[ k + 1 ] ), [ , yc0 ] = arcAt( tc, ARC[ k ] ), [ , yc1 ] = arcAt( tc, ARC[ k + 1 ] );
				const A0 = p( a, d0 ), A1 = p( a, d1 ), C0 = p( c, d0 ), C1 = p( c, d1 ), m = ( ARC[ k ] + ARC[ k + 1 ] ) / 2;
				kit.quadFacing( [ A0[ 0 ], ya0, A0[ 1 ] ], [ C0[ 0 ], yc0, C0[ 1 ] ], [ C1[ 0 ], yc1, C1[ 1 ] ], [ A1[ 0 ], ya1, A1[ 1 ] ], [ nx * Math.cos( m ), Math.sin( m ), nz * Math.cos( m ) ],
					[ [ 0, ya0 - g ], [ L, yc0 - g ], [ L, yc1 - g ], [ 0, ya1 - g ] ] );

			}

			// an end: up to the rounded edge, then fanned from the back under it
			const end = ( q, t, gq, want, uvOff ) => {

				const Bq = p( q, TH ), v = ( d, y ) => { const r = p( q, d ); return [ r[ 0 ], y, r[ 1 ] ]; };
				kit.quadFacing( [ q[ 0 ], base, q[ 1 ] ], [ Bq[ 0 ], base, Bq[ 1 ] ], [ Bq[ 0 ], t - round, Bq[ 1 ] ], [ q[ 0 ], t - round, q[ 1 ] ], want,
					[ [ 0, base - gq + uvOff ], [ TH, base - gq + uvOff ], [ TH, t - round - gq + uvOff ], [ 0, t - round - gq + uvOff ] ] );
				if ( round <= 0 ) return;
				const pts = ARC.map( ( th ) => arcAt( t, th ) ).concat( [ [ TH, t ] ] ), hub = v( TH, t - round );
				for ( let k = 0; k + 1 < pts.length; k ++ ) {

					const P0 = v( ...pts[ k ] ), P1 = v( ...pts[ k + 1 ] );
					kit.quadFacing( hub, P0, P1, P1, want, [ [ TH, t - round - gq + uvOff ], [ pts[ k ][ 0 ], P0[ 1 ] - gq + uvOff ], [ pts[ k + 1 ][ 0 ], P1[ 1 ] - gq + uvOff ], [ pts[ k + 1 ][ 0 ], P1[ 1 ] - gq + uvOff ] ] );

				}

			};
			if ( i === 0 ) end( a, ta, ga, [ - ux, 0, - uz ], 3 );
			// the far end: its foot painted too where it faces the street
			kit.vdata = [ TH, 1, 0.073, 0 ];
			if ( i === wall.length - 2 ) end( c, tc, gc, [ ux, 0, uz ], 0 );

			const top = Math.max( ta, tc );
			this.colliders.addBox( new Vector3( ( a[ 0 ] + c[ 0 ] ) / 2 - nx * TH / 2, ( base + top ) / 2, ( a[ 1 ] + c[ 1 ] ) / 2 - nz * TH / 2 ), new Vector3( L / 2, ( top - base ) / 2, TH / 2 ), Math.atan2( - uz, ux ), { walkable: false, tag: 'wall' } );

		}

	}

	// the fork at the end of the climb down the curtain (photo references/...-img-4390): the two houses before it,
	// the wall between the streets, the long low house past it with its green gate, the signs
	_ornelasFork( list ) {

		const E = this.terrain.ornelasEast, find = ( id ) => list.find( ( q ) => q.b.id === id );
		if ( ! E ) return;
		const T = this.terrain, kit = this.walls;
		const YELLOW = srgbToLinear( [ 0.88, 0.66, 0.2 ] ), CREAM = srgbToLinear( [ 0.92, 0.86, 0.71 ] ), WOOD = srgbToLinear( [ 0.2, 0.12, 0.07 ] ), FRAME = srgbToLinear( [ 0.3, 0.36, 0.28 ] );
		const GREEN = srgbToLinear( [ 0.36, 0.6, 0.48 ] ), GREEN_DARK = srgbToLinear( [ 0.25, 0.44, 0.35 ] ), WHITE = srgbToLinear( [ 0.93, 0.92, 0.88 ] ), BLUE = srgbToLinear( [ 0.08, 0.25, 0.68 ] );
		this._footedWall( E.forkWall, E.forkTop );

		// the house with the steps: cream over a yellow foot, a yellow pilaster at its far corner
		const h1 = find( 299088474 );
		if ( h1 ) {

			const L = Math.hypot( 1.5, 6.7 ), { at, out, ground: g, part, opening, pot, STONE } = this._frontTools( h1, [ [ 75.7, 109.4 ], [ 77.2, 102.7 ] ] );
			const A = out( 0, 0.03 ), C = out( L, 0.03 ), ha = h1.roofH( A[ 0 ], A[ 1 ] ), hc = h1.roofH( C[ 0 ], C[ 1 ] ), p = at( 1 ), n = out( 1, 1 ), o = out( 1, 0 ), want = [ n[ 0 ] - o[ 0 ], 0, n[ 1 ] - o[ 1 ] ];
			kit.color = CREAM;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.quadFacing( [ A[ 0 ], h1.base, A[ 1 ] ], [ C[ 0 ], h1.base, C[ 1 ] ], [ C[ 0 ], hc, C[ 1 ] ], [ A[ 0 ], ha, A[ 1 ] ], want, [ [ 0, 0 ], [ L, 0 ], [ L, 1 ], [ 0, 1 ] ] );
			const FA = out( 0, 0.05 ), FC = out( L, 0.05 ), ga = g( 0 ), gc = g( L ), FOOT = 0.85;
			kit.color = YELLOW;
			kit.quadFacing( [ FA[ 0 ], h1.base, FA[ 1 ] ], [ FC[ 0 ], h1.base, FC[ 1 ] ], [ FC[ 0 ], gc + FOOT, FC[ 1 ] ], [ FA[ 0 ], ga + FOOT, FA[ 1 ] ], want, [ [ 0, 0 ], [ L, 0 ], [ L, 1 ], [ 0, 1 ] ] );
			part( L - 0.34, L, h1.base, h1.roofH( ...out( L, 0.1 ) ), 0.1, YELLOW );
			const DOOR_T = 5, up = g( DOOR_T ) + 2.95;
			// the door over two worn steps, a window beside it, two over them, a pot on its hoop
			const stepY = g( DOOR_T + 1 ) + 0.02;
			part( DOOR_T - 1.1, DOOR_T + 1.1, h1.base, stepY + 0.17, 1.05, STONE );
			part( DOOR_T - 0.95, DOOR_T + 0.95, h1.base, stepY + 0.34, 0.55, STONE );
			{

				const yaw = at( DOOR_T ).yaw, foot = stepY - 0.4;
				for ( const [ proud, half, top ] of [ [ 1.05, 1.1, 0.17 ], [ 0.55, 0.95, 0.34 ] ] ) {

					const [ cx, cz ] = out( DOOR_T, proud / 2 ), y1 = stepY + top;
					this.colliders.addBox( new Vector3( cx, ( foot + y1 ) / 2, cz ), new Vector3( half, ( y1 - foot ) / 2, proud / 2 ), yaw, { walkable: true, tag: 'stair' } );

				}

			}

			opening( DOOR_T, stepY + 0.34, 1, 2.2, true, WOOD );
			opening( 2.2, g( 2.2 ) + 1, 0.8, 1.2, false, undefined, FRAME );
			opening( DOOR_T, up, 0.85, 1.2, false, undefined, FRAME );
			opening( 2.2, up, 0.85, 1.2, false, undefined, FRAME );
			pot( DOOR_T + 1, up + 0.65, 51 );

		}

		// the low one after it: a blue foot, one window with wooden shutters, a meter box
		const h2 = find( 299088432 );
		if ( h2 ) {

			const L = Math.hypot( 2.4, 5.2 ), { ground: g, plaster, part, opening } = this._frontTools( h2, [ [ 77.2, 102.7 ], [ 79.6, 97.5 ] ] );
			plaster( 0, L, [ 0.13, 0.24, 0.6 ], 0.073 );
			opening( 3.1, g( 3.1 ) + 1.05, 0.8, 1.1, false, undefined, WOOD );
			part( 1.2, 1.55, g( 1.2 ) + 0.6, g( 1.2 ) + 1.05, 0.05, srgbToLinear( [ 0.78, 0.76, 0.7 ] ) );

		}

		// the long one: white, a yellow foot, the wall across its yard's mouth carrying on its line; the green gate
		// in that; a blue sign on the wall beside it; on the stone wall's
		// return (Walls._ornelasForkStone) a tile plaque and a lamp
		const h3 = find( 299088405 );
		if ( h3 ) {

			const LINE = [ [ 83.4, 81.4 ], [ 81.8, 68.8 ], [ 83.3, 51.6 ] ], B = Math.hypot( 1.6, 12.6 ), END = B + Math.hypot( 1.5, 17.2 );
			const { ground: g, plaster, part } = this._frontTools( h3, LINE, - 1 );
			this.colliders.addBox( new Vector3( 82.6, g( 6 ) + 1, 75.1 ), new Vector3( 6.35, 3, 0.2 ), Math.atan2( 0.992, - 0.126 ), { walkable: false, tag: 'wall' } );
			plaster( 0, B, [ 0.88, 0.66, 0.2 ], 0.073 );
			plaster( B, END, [ 0.88, 0.66, 0.2 ], 0.073 );
			const y0 = g( 3.1 ) - 0.1, t0 = 0.9, t1 = 5.4;
			part( t0, t1, y0, y0 + 2.5, 0.08, GREEN );
			for ( let t = t0 + 0.14; t < t1; t += 0.28 ) part( t - 0.02, t + 0.02, y0, y0 + 2.5, 0.1, GREEN_DARK );
			part( ( t0 + t1 ) / 2 - 0.04, ( t0 + t1 ) / 2 + 0.04, y0, y0 + 2.5, 0.12, GREEN_DARK );
			for ( const y of [ 0.15, 1.2, 2.4 ] ) part( t0, t1, y0 + y - 0.05, y0 + y + 0.05, 0.12, GREEN_DARK );
			part( 6.9, 7.4, g( 7 ) + 1.9, g( 7 ) + 2.4, 0.05, BLUE );
			part( 7.08, 7.22, g( 7 ) + 1.98, g( 7 ) + 2.28, 0.06, WHITE );

			const R = this._frontTools( h3, [ [ 83.4, 81.4 ], [ 86, 83.1 ] ] ), gr = R.ground( 1.5 ) + 0.2;
			R.part( 0.7, 1.6, gr + 1.5, gr + 2.05, 0.3, WHITE );
			R.part( 0.8, 1.5, gr + 1.6, gr + 1.95, 0.32, BLUE );
			R.part( 2.25, 2.4, gr + 1.95, gr + 2.3, 0.45, srgbToLinear( [ 0.12, 0.12, 0.12 ] ) );
			R.part( 2.27, 2.38, gr + 1.65, gr + 1.95, 0.45, srgbToLinear( [ 0.86, 0.84, 0.72 ] ) );

		}

		// the small round metal lid set in the setts near the climb's start
		{

			const x = 72.1, z = 107.5, y = T.heightAt( x, z ) + 0.02, n = 12;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			for ( const [ r, up, c ] of [ [ 0.09, 0, [ 0.1, 0.1, 0.1 ] ], [ 0.06, 0.004, [ 0.3, 0.31, 0.3 ] ] ] ) {

				kit.color = srgbToLinear( c );
				for ( let i = 0; i < n; i ++ ) {

					const a0 = i / n * Math.PI * 2, a1 = ( i + 1 ) / n * Math.PI * 2;
					kit.tri( [ x, y + up, z ], [ x + Math.cos( a1 ) * r, y + up, z + Math.sin( a1 ) * r ], [ x + Math.cos( a0 ) * r, y + up, z + Math.sin( a0 ) * r ], [ [ 0, 0 ], [ 0, 0 ], [ 0, 0 ] ], [ 0, 1, 0 ] );

				}

			}

		}

		// the round sign by the curtain, on its post, seen from behind going down
		{

			const x = 71.1, z = 98.8, y = T.heightAt( x, z ), GREY = srgbToLinear( [ 0.36, 0.37, 0.37 ] ), r = 0.31, n = 6;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.color = GREY;
			kit.box( x, y + 1.15, z + 0.02, 0.07, 2.3, 0.07, 0, 'bottom' );
			const disc = ( cy, rad, dz, c ) => {

				kit.color = c;
				for ( let i = 0; i < n; i ++ ) {

					const v0 = - rad + 2 * rad * i / n, v1 = v0 + 2 * rad / n, vm = Math.max( Math.abs( v0 ), Math.abs( v1 ) ) * 0.85;
					kit.box( x, cy + ( v0 + v1 ) / 2, z + dz, 2 * Math.sqrt( Math.max( 0, rad * rad - vm * vm ) ), v1 - v0, 0.02, 0, 'bottom' );

				}

			};
			disc( y + 2, r, 0.05, GREY );
			disc( y + 2, r, - 0.01, srgbToLinear( [ 0.75, 0.1, 0.08 ] ) );
			disc( y + 2, r * 0.76, - 0.03, srgbToLinear( [ 0.1, 0.28, 0.72 ] ) );
			this.colliders.addBox( new Vector3( x, y + 1.15, z ), new Vector3( 0.06, 1.15, 0.06 ), 0, { walkable: false, tag: 'sign' } );

		}

	}

	// a line of small pale stones set in the street, lying on its slope
	_stoneLine( pts, width = 0.3 ) {

		const T = this.terrain, kit = this.walls, rand = mulberry32( 4392 );
		for ( let i = 0; i + 1 < pts.length; i ++ ) {

			const a = pts[ i ], b = pts[ i + 1 ];
			const L = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ), ux = ( b[ 0 ] - a[ 0 ] ) / L, uz = ( b[ 1 ] - a[ 1 ] ) / L;
			for ( let d = 0; d < L - 0.1; ) {

				const len = Math.min( 0.28 + rand() * 0.22, L - d ), hw = width / 2 * ( 0.85 + rand() * 0.3 ), off = ( rand() - 0.5 ) * 0.05, v = 0.6 + rand() * 0.14;
				const P = ( t, s ) => {

					const x = a[ 0 ] + ux * ( d + t ) - uz * ( off + s ), z = a[ 1 ] + uz * ( d + t ) + ux * ( off + s );
					return [ x, T.heightAt( x, z ) + 0.025, z ];

				};
				kit.color = srgbToLinear( [ v, v * 0.96, v * 0.86 ] );
				kit.vdata = [ len, 1, 0.1 + rand() * 0.2, 0 ]; // no windows
				kit.quadFacing( P( 0.02, - hw ), P( len - 0.02, - hw ), P( len - 0.02, hw ), P( 0.02, hw ), [ 0, 1, 0 ], [ [ 0, 0 ], [ len, 0 ], [ len, 0.3 ], [ 0, 0.3 ] ] );
				d += len;

			}

		}

	}

	// a whitewashed wall along pts (the Casa da Música's terrace), with a painted base band, from below the
	// ground up to `top`
	_parapet( { pts, top, thick }, paint ) {

		const T = this.terrain, kit = this.walls;
		kit.color = srgbToLinear( paint );
		for ( let i = 0; i + 1 < pts.length; i ++ ) {

			const a = pts[ i ], c = pts[ i + 1 ];
			const L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] );
			const ux = ( c[ 0 ] - a[ 0 ] ) / L, uz = ( c[ 1 ] - a[ 1 ] ) / L;
			const nx = - uz * thick / 2, nz = ux * thick / 2; // across the wall
			const g = Math.min( T.heightAt( a[ 0 ], a[ 1 ] ), T.heightAt( c[ 0 ], c[ 1 ] ) );
			const base = g - 0.8;
			kit.vdata = [ L, 1, 0.71 + i, 0 ]; // no windows
			for ( const s of [ - 1, 1 ] ) {

				const A = [ a[ 0 ] + nx * s, a[ 1 ] + nz * s ], C = [ c[ 0 ] + nx * s, c[ 1 ] + nz * s ];
				kit.quadFacing( [ A[ 0 ], base, A[ 1 ] ], [ C[ 0 ], base, C[ 1 ] ], [ C[ 0 ], top, C[ 1 ] ], [ A[ 0 ], top, A[ 1 ] ], [ nx * s, 0, nz * s ],
					[ [ 0, base - g ], [ L, base - g ], [ L, top - g ], [ 0, top - g ] ] );

			}

			kit.quadFacing( [ a[ 0 ] - nx, top, a[ 1 ] - nz ], [ c[ 0 ] - nx, top, c[ 1 ] - nz ], [ c[ 0 ] + nx, top, c[ 1 ] + nz ], [ a[ 0 ] + nx, top, a[ 1 ] + nz ], [ 0, 1, 0 ] );
			for ( const [ e, f ] of [ [ a, - 1 ], [ c, 1 ] ] ) kit.quadFacing( [ e[ 0 ] - nx, base, e[ 1 ] - nz ], [ e[ 0 ] + nx, base, e[ 1 ] + nz ], [ e[ 0 ] + nx, top, e[ 1 ] + nz ], [ e[ 0 ] - nx, top, e[ 1 ] - nz ], [ ux * f, 0, uz * f ] );
			this.colliders.addBox( new Vector3( ( a[ 0 ] + c[ 0 ] ) / 2, ( base + top ) / 2, ( a[ 1 ] + c[ 1 ] ) / 2 ), new Vector3( L / 2, ( top - base ) / 2, thick / 2 ), Math.atan2( - uz, ux ), { walkable: false, tag: 'wall' } );

		}

	}

	_building( f, rand ) {

		const T = this.terrain;
		const { b, poly } = f;
		const isChurch = b.building === 'church' || b.building === 'chapel' || b.amenity === 'place_of_worship';
		const isTower = b.man_made === 'tower';
		const inTown = T.isInsideTown( f.cx, f.cz );
		let gMin = Infinity, gMax = - Infinity;
		for ( const [ x, z ] of poly ) {

			const g = T.heightAt( x, z );
			gMin = Math.min( gMin, g ); gMax = Math.max( gMax, g );

		}

		const gC = T.heightAt( f.cx, f.cz );
		gMin = Math.min( gMin, gC ); gMax = Math.max( gMax, gC );
		// storeys: tagged, or by size (small houses 1-2, bigger 2-3); churches by area
		const tagged = STOREYS[ b.id ] ?? Number( b[ 'building:levels' ] );
		let storeys = tagged > 0 ? tagged : f.area < 60 ? 1 + ( rand() < 0.6 ? 1 : 0 ) : f.area < 160 ? 2 : 2 + ( rand() < 0.3 ? 1 : 0 );
		if ( ! inTown && tagged <= 0 && rand() < 0.3 ) storeys = Math.max( 1, storeys - 1 );
		// the eave from the mean ground (on a slope the downhill side shows a little more wall)
		// (a footprint reaching over the drop at the wall's foot doesn't make the house taller)
		const gLow = Math.max( gMin, gMax - 3.5 );
		let eave = Math.max( ( gLow + gMax ) / 2 + storeys * STOREY + 0.2, gMax + 2.7 );
		if ( isChurch ) eave = gMax + Math.min( 13, 6 + Math.sqrt( f.area ) * 0.5 );
		if ( isTower ) eave = gMax + 16;
		if ( EAVE[ b.id ] ) eave = EAVE[ b.id ];
		const base = gMin - 1.2;

		// roof: gable along the oriented box, ridge through its centre
		let obb = orientedBox( poly );
		if ( RIDGE[ b.id ] ) {

			// (the box round the footprint along the given direction instead)
			const [ ux, uz ] = RIDGE[ b.id ];
			let x0 = Infinity, x1 = - Infinity, z0 = Infinity, z1 = - Infinity;
			for ( const q of poly ) {

				const lx = q[ 0 ] * ux + q[ 1 ] * uz, lz = - q[ 0 ] * uz + q[ 1 ] * ux;
				x0 = Math.min( x0, lx ); x1 = Math.max( x1, lx ); z0 = Math.min( z0, lz ); z1 = Math.max( z1, lz );

			}

			const lcx = ( x0 + x1 ) / 2, lcz = ( z0 + z1 ) / 2;
			obb = { cx: lcx * ux - lcz * uz, cz: lcx * uz + lcz * ux, hx: ( x1 - x0 ) / 2, hz: ( z1 - z0 ) / 2, ux, uz, yaw: Math.atan2( - uz, ux ) };

		}
		const ux = obb.ux, uz = obb.uz; // ridge direction
		const vx = - uz, vz = ux; // across
		const halfW = obb.hz;
		const rise = Math.min( halfW * PITCH, isTower ? 4 : MAX_RISE );
		const flat = halfW - rise / PITCH; // half width of a flat ridge strip (0 normally)
		const local = ( x, z ) => [ ( x - obb.cx ) * ux + ( z - obb.cz ) * uz, ( x - obb.cx ) * vx + ( z - obb.cz ) * vz ];
		const roofH = ( x, z ) => {

			const a = Math.abs( local( x, z )[ 1 ] );
			return eave + Math.max( 0, Math.min( rise, ( halfW - a ) * PITCH ) );

		};

		f.roofH = roofH; // (for a front built over this wall: Town._ornelasFronts)
		f.base = base;

		// split the outline where it crosses a roof crease (the ridge, the flat strip's edges)
		const creases = flat > 0.05 ? [ - flat, flat ] : [ 0 ];
		let outline = poly;
		for ( const c of creases ) outline = splitAt( outline, ( q ) => local( q[ 0 ], q[ 1 ] )[ 1 ] - c );

		// paint
		const tr = rand();
		let acc = 0, trim = TRIMS[ 0 ][ 1 ];
		for ( const [ w, c ] of TRIMS ) {

			acc += w;
			if ( tr < acc ) {

				trim = c;
				break;

			}

		}

		this.walls.color = srgbToLinear( f.paint || PAINT[ b.id ] || trim );
		const seed = rand();

		// walls (of bare golden stone for STONE_HOUSES: no painted openings, Walls sets its own in them)
		const stoneAt = STONE_HOUSES[ b.id ], isStone = !! stoneAt && pointInPolygon( stoneAt[ 0 ], stoneAt[ 1 ], poly );
		const kit = isStone ? this.stoneWalls : this.walls;
		if ( isStone ) kit.color = [ 1.3, 1.02, 0.68 ];
		for ( let i = 0; i < outline.length; i ++ ) {

			const a = outline[ i ], c = outline[ ( i + 1 ) % outline.length ];
			const L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] );
			if ( L < 0.05 ) continue;
			const nx = ( c[ 1 ] - a[ 1 ] ) / L, nz = - ( c[ 0 ] - a[ 0 ] ) / L; // outward for a CCW (x, z) polygon
			const mx = ( a[ 0 ] + c[ 0 ] ) / 2, mz = ( a[ 1 ] + c[ 1 ] ) / 2;
			// a party wall (another house right against it) gets no windows
			const party = this._inOther( mx + nx * 0.8, mz + nz * 0.8, f );
			const ga = T.heightAt( a[ 0 ], a[ 1 ] ), gc = T.heightAt( c[ 0 ], c[ 1 ] ), gEdge = Math.min( ga, gc );
			const blank = ( BLANK_FRONTS[ b.id ] || [] ).some( ( q ) => segDist( q[ 0 ], q[ 1 ], a, c ) < 0.6 );
			const facade = ! party && ! blank && L > 1.6 ? 1 : 0;
			// openings: in storeys above the lowest ground at this edge; the ground's slope along it rides
			// in w (see TownMaterials) so the base band and the street-level doors follow the street
			const st = isChurch ? 1 : Math.max( 1, Math.round( ( eave - gEdge ) / STOREY ) );
			const slope = Math.max( - 0.95, Math.min( 0.95, ( gc - ga ) / L ) );
			kit.vdata = isStone ? [ seed * 50 + i, 0.45, 0, 0 ] : [ L, st, seed + i * 0.137, facade + slope * 0.4 ];
			const ha = roofH( a[ 0 ], a[ 1 ] ), hc = roofH( c[ 0 ], c[ 1 ] );
			kit.quadFacing( [ a[ 0 ], base, a[ 1 ] ], [ c[ 0 ], base, c[ 1 ] ], [ c[ 0 ], hc, c[ 1 ] ], [ a[ 0 ], ha, a[ 1 ] ], [ nx, 0, nz ],
				[ [ 0, base - gEdge ], [ L, base - gEdge ], [ L, hc - gEdge ], [ 0, ha - gEdge ] ] );
			// collider along the edge (not where the house runs under the wall walk: the walk stays clear)
			const onWalk = this.wallsRef && this.wallsRef._nearestWalk( mx, mz, 2.2 );
			// a street running through the footprint passes under the house (Óbidos' arched passages)
			const passage = this._crossesStreet( a, c );
			if ( ! onWalk && ! passage ) this.colliders.addBox( new Vector3( mx - nx * 0.2, ( base + eave ) / 2, mz - nz * 0.2 ), new Vector3( L / 2 + 0.05, ( eave - base ) / 2, 0.2 ), Math.atan2( - ( c[ 1 ] - a[ 1 ] ), c[ 0 ] - a[ 0 ] ), { walkable: false, tag: 'house' } );

		}

		// roof planes: the outline clipped into the strips between creases, each triangulated
		const roof = this.roofs;
		roof.color = [ 1, 1, 1 ];
		roof.vdata = [ seed, inTown ? 0.4 + rand() * 0.5 : rand() * 0.4, 0, 0 ];
		const bands = flat > 0.05 ? [ [ - Infinity, - flat ], [ - flat, flat ], [ flat, Infinity ] ] : [ [ - Infinity, 0 ], [ 0, Infinity ] ];
		const slopeLen = Math.sqrt( 1 + PITCH * PITCH );
		for ( const [ lo, hi ] of bands ) {

			let part = clipBand( outline, ( q ) => local( q[ 0 ], q[ 1 ] )[ 1 ], lo, hi );
			if ( part.length < 3 ) continue;
			const tris = earcut( part );
			for ( const [ i0, i1, i2 ] of tris ) {

				const P = [ part[ i0 ], part[ i1 ], part[ i2 ] ].map( ( q ) => [ q[ 0 ], roofH( q[ 0 ], q[ 1 ] ) + 0.02, q[ 1 ] ] );
				const uv = [ part[ i0 ], part[ i1 ], part[ i2 ] ].map( ( q ) => {

					const [ lx, lz ] = local( q[ 0 ], q[ 1 ] );
					return [ lx, ( Math.abs( lz ) - ( halfW - rise / PITCH ) ) * slopeLen ];

				} );
				// up-facing (the earcut winding follows the outline: counter-clockwise in x, z)
				const n = triNormal( P[ 0 ], P[ 1 ], P[ 2 ] );
				if ( n[ 1 ] < 0 ) roof.tri( P[ 0 ], P[ 2 ], P[ 1 ], [ uv[ 0 ], uv[ 2 ], uv[ 1 ] ], [ - n[ 0 ], - n[ 1 ], - n[ 2 ] ] );
				else roof.tri( P[ 0 ], P[ 1 ], P[ 2 ], uv, n );

			}

		}

		// eaves: a thin tile edge course round the outline, 0.25 m out (the shadow line under the roof)
		for ( let i = 0; i < outline.length; i ++ ) {

			const a = outline[ i ], c = outline[ ( i + 1 ) % outline.length ];
			const L = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] );
			if ( L < 0.05 ) continue;
			const nx = ( c[ 1 ] - a[ 1 ] ) / L, nz = - ( c[ 0 ] - a[ 0 ] ) / L;
			// (not along a BLANK_FRONTS front: Walls carries that one up into its own gable)
			if ( ( BLANK_FRONTS[ b.id ] || [] ).some( ( q ) => segDist( q[ 0 ], q[ 1 ], a, c ) < 0.6 ) ) continue;
			const ha = roofH( a[ 0 ], a[ 1 ] ) + 0.02, hc = roofH( c[ 0 ], c[ 1 ] ) + 0.02;
			const o = 0.28, d = 0.14;
			kit.color = [ 0.93, 0.92, 0.9 ];
			kit.vdata = [ L, 0, 0, 0 ];
			// soffit (white, under the overhang) and the tile edge
			roof.quadFacing( [ a[ 0 ], ha, a[ 1 ] ], [ c[ 0 ], hc, c[ 1 ] ], [ c[ 0 ] + nx * o, hc - d, c[ 1 ] + nz * o ], [ a[ 0 ] + nx * o, ha - d, a[ 1 ] + nz * o ], [ nx * 0.3, 1, nz * 0.3 ],
				[ [ 0, 0 ], [ L, 0 ], [ L, o ], [ 0, o ] ] );
			kit.quadFacing( [ a[ 0 ] + nx * o, ha - d - 0.1, a[ 1 ] + nz * o ], [ c[ 0 ] + nx * o, hc - d - 0.1, c[ 1 ] + nz * o ], [ c[ 0 ], hc - 0.1, c[ 1 ] ], [ a[ 0 ], ha - 0.1, a[ 1 ] ], [ 0, - 1, 0 ],
				[ [ 0, 9 ], [ L, 9 ], [ L, 9 ], [ 0, 9 ] ] );
			roof.quadFacing( [ a[ 0 ] + nx * o, ha - d - 0.1, a[ 1 ] + nz * o ], [ c[ 0 ] + nx * o, hc - d - 0.1, c[ 1 ] + nz * o ], [ c[ 0 ] + nx * o, hc - d, c[ 1 ] + nz * o ], [ a[ 0 ] + nx * o, ha - d, a[ 1 ] + nz * o ], [ nx, 0, nz ],
				[ [ 0, 0 ], [ L, 0 ], [ L, 0.1 ], [ 0, 0.1 ] ] );

		}

		// a chimney on some houses
		if ( ! isChurch && ! isTower && f.area > 25 && rand() < 0.45 ) {

			const t = ( rand() - 0.5 ) * obb.hx * 1.2, s2 = ( rand() - 0.5 ) * halfW * 0.8;
			const x = obb.cx + ux * t + vx * s2, z = obb.cz + uz * t + vz * s2;
			if ( pointInPolygon( x, z, poly ) ) {

				const h0 = roofH( x, z );
				kit.color = [ 0.93, 0.92, 0.89 ];
				kit.vdata = [ 0.6, 0, seed, 0 ];
				const yaw = Math.atan2( - uz, ux );
				kit.box( x, h0 + 0.5, z, 0.55, 1.6, 0.55, yaw, 'bottom' );
				roof.vdata = [ seed, 0.6, 0, 0 ];
				roof.box( x, h0 + 1.38, z, 0.75, 0.12, 0.75, yaw, 'bottom' );

			}

		}

		this.buildings.push( { x: f.cx, z: f.cz, eave, base, storeys, church: isChurch, name: b.name, id: b.id } );

	}

}

// a building's footprints: its outline, or, where a street passes under it (PASSAGES), the two wings either
// side of the passage (the outline clipped to each side of it), the passage noted for _passageBody
Town.prototype._pieces = function ( b ) {

	if ( PARTS[ b.id ] ) return PARTS[ b.id ].map( ( p ) => Object.assign( p.pts.map( ( q ) => [ ...q ] ), { part: p.id } ) );
	const outline = OUTLINE[ b.id ] || b.pts, P = PASSAGES[ b.id ];
	const st = P && OSM.streets.find( ( s ) => s.id === P.street );
	if ( ! st ) return [ outline ];
	const [ A0, B0 ] = st.pts, L = Math.hypot( B0[ 0 ] - A0[ 0 ], B0[ 1 ] - A0[ 1 ] );
	const u = [ ( B0[ 0 ] - A0[ 0 ] ) / L, ( B0[ 1 ] - A0[ 1 ] ) / L ], n = [ u[ 1 ], - u[ 0 ] ], sh = P.shift || 0;
	const A = [ A0[ 0 ] + n[ 0 ] * sh, A0[ 1 ] + n[ 1 ] * sh ], B = [ B0[ 0 ] + n[ 0 ] * sh, B0[ 1 ] + n[ 1 ] * sh ];
	const c = ( A[ 0 ] + B[ 0 ] ) / 2 * n[ 0 ] + ( A[ 1 ] + B[ 1 ] ) / 2 * n[ 1 ];
	this.passages.push( { id: b.id, A, B, u, n, half: P.half, opt: P } );
	const pts = outline[ 0 ][ 0 ] === outline[ outline.length - 1 ][ 0 ] && outline[ 0 ][ 1 ] === outline[ outline.length - 1 ][ 1 ] ? outline.slice( 0, - 1 ) : outline;
	const left = clipHalf( pts, n, c - P.half, - 1 ), right = clipHalf( pts, n, c + P.half, 1 );
	if ( ! P.court?.left && ! P.court?.right ) return [ left, right ].filter( ( q ) => q.length >= 3 );
	// a court with the left wing standing back along it: that wing in three, the middle one behind the set-back
	// line from the east wall to the outline (the house over the west arch fills the rest, _passageBody); the
	// others drawn with their own random numbers, so the town's other houses keep theirs
	const open = ( q ) => q.length > 1 && q[ 0 ][ 0 ] === q.at( - 1 )[ 0 ] && q[ 0 ][ 1 ] === q.at( - 1 )[ 1 ] ? q.slice( 0, - 1 ) : q;
	const cu = ( A[ 0 ] + B[ 0 ] ) / 2 * u[ 0 ] + ( A[ 1 ] + B[ 1 ] ) / 2 * u[ 1 ], half = ( L + 0.6 ) / 2;
	const sW = P.court.s0, sE = - half + ( P.east ? P.east.depth : 0 ), W = open( left );
	const mid = clipHalf( open( clipHalf( W, u, cu + sE, 1 ) ), n, c - P.half - P.court.left, - 1 );
	const west = Object.assign( clipHalf( open( clipHalf( W, u, cu + sW, 1 ) ), n, c - P.half - P.court.left, 1 ), { ownSeed: 4711 } ), east = Object.assign( clipHalf( W, u, cu + sE, - 1 ), { ownSeed: 4712 } );
	// and the right wing the same way, standing back along the court (the bar's side)
	const RW = open( right ), rb = c + P.half + ( P.court.right || 0 );
	const rMid = clipHalf( open( clipHalf( RW, u, cu + sE, 1 ) ), n, rb, 1 );
	const rWest = Object.assign( clipHalf( open( clipHalf( RW, u, cu + sW, 1 ) ), n, rb, - 1 ), { ownSeed: 4713 } ), rEast = Object.assign( clipHalf( RW, u, cu + sE, - 1 ), { ownSeed: 4714 } );
	return [ mid, rMid, west, east, rWest, rEast ].filter( ( q ) => q.length >= 3 );

};

// the body over a passage (PASSAGES): from a little over head height up to the lower wing's eave, across
// the passage between the wings and a little past its ends, its two faces arched over it, the soffit
// following the arch, a gabled tiled roof along it
Town.prototype._passageBody = function ( p, rand ) {

	const T = this.terrain, stone = !! STONE_HOUSES[ p.id ], kit = stone ? this.stoneWalls : this.walls, roof = this.roofs;
	const wings = this.buildings.filter( ( b ) => b.id === p.id );
	if ( wings.length < 2 ) return;
	const O = p.opt, R = p.half, OVER = 0.3;
	const c = [ ( p.A[ 0 ] + p.B[ 0 ] ) / 2, ( p.A[ 1 ] + p.B[ 1 ] ) / 2 ], L = Math.hypot( p.B[ 0 ] - p.A[ 0 ], p.B[ 1 ] - p.A[ 1 ] ) + 2 * OVER;
	const at = ( s, a ) => [ c[ 0 ] + p.u[ 0 ] * s + p.n[ 0 ] * a, c[ 1 ] + p.u[ 1 ] * s + p.n[ 1 ] * a ];
	// a high arch springs from over the higher end; a low one (O.spring) from over each face's own street, the
	// vault sloping between them
	const g = Math.max( T.heightAt( ...p.A ), T.heightAt( ...p.B ) );
	const lv = O.levels && T[ O.levels ];
	const gEnd = ( s ) => ! O.spring ? g : lv ? ( s < 0 ? lv.yE : lv.yW ) : T.heightAt( ...at( s, 0 ) );
	// (each end's springing, the vault's straight between them)
	const sE = gEnd( - L / 2 ) + ( O.springEast || O.spring || 2.5 ), sW = gEnd( L / 2 ) + ( O.spring || 2.5 );
	const springAt = ( s ) => sE + ( sW - sE ) * ( s / L + 0.5 ), spring = Math.max( sE, sW );
	// the arch's height over its springing across it: round, or pointed (two arcs of radius r meeting at the crown)
	const r = R * ( O.point || 1 ), rise = ( a ) => Math.sqrt( Math.max( 0, r * r - ( Math.abs( a ) + r - R ) ** 2 ) ), crown = rise( 0 );
	// (up to the lower wing's eave, and at least a storey's worth over the arch)
	// (in stone, beside the house-tower: lower, one room over the arch; photo references/...-1912-3408fb6f-...)
	const top = stone ? spring + R + 2.3 : Math.max( Math.min( ...wings.map( ( b ) => b.eave ) ), spring + crown + ( O.front ? 4.85 : 1.4 ) );
	const archY = ( a, s = - L / 2 ) => springAt( s ) + rise( a );
	kit.color = stone ? [ 1.3, 1.02, 0.68 ] : srgbToLinear( [ 0.93, 0.92, 0.89 ] );
	kit.vdata = stone ? [ 17.3, 0.45, 0, 0 ] : [ L, 1, 0.31, 0 ];
	const SUB = 16; // (fewer and the vault shows its facets)
	const faces = O.east ? [ [ L / 2, 1 ] ] : [ [ - L / 2, - 1 ], [ L / 2, 1 ] ];
	// (with a court the body is only over the west part; its inner face looks into the court)
	const sB = O.court ? O.court.s0 : - L / 2;
	for ( const [ s, dir ] of O.court ? [ ...faces, [ sB, - 1 ] ] : faces ) {

		// a face: from the arch up to the top, in slices across the passage
		for ( let k = 0; k < SUB; k ++ ) {

			const a0 = - R + 2 * R * k / SUB, a1 = a0 + 2 * R / SUB, P0 = at( s, a0 ), P1 = at( s, a1 ), y0 = archY( a0, s ), y1 = archY( a1, s );
			kit.quadFacing( [ P0[ 0 ], y0, P0[ 1 ] ], [ P1[ 0 ], y1, P1[ 1 ] ], [ P1[ 0 ], top, P1[ 1 ] ], [ P0[ 0 ], top, P0[ 1 ] ], [ p.u[ 0 ] * dir, 0, p.u[ 1 ] * dir ],
				[ [ a0 + R, y0 - g ], [ a1 + R, y1 - g ], [ a1 + R, top - g ], [ a0 + R, top - g ] ] );

		}

	}

	for ( let k = 0; k < SUB; k ++ ) {

		// the soffit
		const a0 = - R + 2 * R * k / SUB, a1 = a0 + 2 * R / SUB;
		const P0 = at( sB, a0 ), P1 = at( sB, a1 ), Q0 = at( L / 2, a0 ), Q1 = at( L / 2, a1 );
		kit.quadFacing( [ P0[ 0 ], archY( a0, sB ), P0[ 1 ] ], [ P1[ 0 ], archY( a1, sB ), P1[ 1 ] ], [ Q1[ 0 ], archY( a1, L / 2 ), Q1[ 1 ] ], [ Q0[ 0 ], archY( a0, L / 2 ), Q0[ 1 ] ], [ 0, - 1, 0 ] );

	}

	if ( O.east ) {

		// the east face a wall depth thick, its own round arch in it: the outer face (from the arch, or the street
		// beside it, up to the top), the inner (up to the vault), the arch's soffit through it, its jambs, a ring
		// of grey stones round it outside and a small window in a stone frame over it
		const E = O.east, s0 = - L / 2, s1 = s0 + E.depth, gE = gEnd( s0 ), sp = gE + E.spring, r2 = E.half, c2 = E.at;
		// (with a court it is only a wall: up to the wings' eaves, its window over the arch lower, tiles on top)
		const wy = sp + r2 + ( O.court ? 1.7 : 2.3 ), eT = O.court ? Math.max( Math.min( ...wings.map( ( b ) => b.eave ) ), wy + 0.96 + 0.4 ) : top;
		const low = ( a ) => Math.abs( a - c2 ) < r2 ? sp + Math.sqrt( Math.max( 0, r2 * r2 - ( a - c2 ) ** 2 ) ) : gE - 0.3;
		const cuts = [ - R ];
		for ( let k = 0; k <= 16; k ++ ) cuts.push( c2 - r2 + 2 * r2 * k / 16 );
		cuts.push( R );
		const V = ( s, a, y ) => { const q = at( s, a ); return [ q[ 0 ], y, q[ 1 ] ]; };
		const out = [ - p.u[ 0 ], 0, - p.u[ 1 ] ], inn = [ p.u[ 0 ], 0, p.u[ 1 ] ];
		kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
		kit.vdata = [ L, 1, 0.31, 0 ];
		for ( let i = 0; i + 1 < cuts.length; i ++ ) {

			const a0 = cuts[ i ], a1 = cuts[ i + 1 ];
			if ( a1 - a0 < 1e-3 ) continue;
			// (the slice's middle decides whether it is the arch's or beside it)
			const open = Math.abs( ( a0 + a1 ) / 2 - c2 ) < r2, y0 = open ? low( a0 ) : gE - 0.3, y1 = open ? low( a1 ) : gE - 0.3;
			kit.quadFacing( V( s0, a0, y0 ), V( s0, a1, y1 ), V( s0, a1, eT ), V( s0, a0, eT ), out, [ [ a0 + R, y0 - g ], [ a1 + R, y1 - g ], [ a1 + R, eT - g ], [ a0 + R, eT - g ] ] );
			const v0 = O.court ? eT : archY( a0, s1 ), v1 = O.court ? eT : archY( a1, s1 );
			if ( v0 > y0 || v1 > y1 ) kit.quadFacing( V( s1, a0, y0 ), V( s1, a1, y1 ), V( s1, a1, Math.max( y1, v1 ) ), V( s1, a0, Math.max( y0, v0 ) ), inn );
			if ( open ) kit.quadFacing( V( s0, a0, y0 ), V( s0, a1, y1 ), V( s1, a1, y1 ), V( s1, a0, y0 ), [ 0, - 1, 0 ] );

		}

		for ( const side of [ - 1, 1 ] ) {

			const a = c2 + side * r2;
			kit.quadFacing( V( s0, a, gE - 0.3 ), V( s1, a, gE - 0.3 ), V( s1, a, sp ), V( s0, a, sp ), [ - p.n[ 0 ] * side, 0, - p.n[ 1 ] * side ] );

		}

		if ( O.court ) {

			// the court covered over (as the user knows it): a gable roof like its neighbours' from over the east wall
			// to the house over the west arch, its eaves on the court's side walls, a gable over the east arch;
			// boarded underneath
			const cL = - R - ( O.court.left || 0 ), cR = R + ( O.court.right || 0 ), cm = ( cL + cR ) / 2, hw = ( cR - cL ) / 2;
			const RS = hw * 0.42, yR = eT + RS, sA = s0 - 0.3, sZ = sB, len = sZ - sA, slope = Math.hypot( hw + 0.15, RS );
			roof.color = [ 1, 1, 1 ];
			roof.vdata = [ 0.37, 0.5, 0, 0 ]; // (not rand(): the houses drawn after keep their numbers)
			kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
			for ( const side of [ - 1, 1 ] ) {

				// (each slope a little past the ridge, so no seam shows along it)
				const ae = side < 0 ? cL - 0.15 : cR + 0.15, ye = eT - 0.15 * RS / hw, ar = cm - side * 0.08, yr = yR + 0.04;
				const up = [ p.n[ 0 ] * side * 0.42, 1, p.n[ 1 ] * side * 0.42 ];
				roof.quadFacing( V( sA, ar, yr ), V( sZ, ar, yr ), V( sZ, ae, ye ), V( sA, ae, ye ), up, [ [ 0, 0 ], [ len, 0 ], [ len, slope ], [ 0, slope ] ] );
				// its verge over the east wall
				roof.quadFacing( V( sA, ar, yr ), V( sA, ae, ye ), V( sA, ae, ye - 0.1 ), V( sA, ar, yr - 0.1 ), [ - p.u[ 0 ], 0, - p.u[ 1 ] ], [ [ 0, 0 ], [ slope, 0 ], [ slope, 0.1 ], [ 0, 0.1 ] ] );
				// boards under it, whitewashed (dark wood reads black in its shade)
				kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
				kit.vdata = [ 0, 0, 0.53, 4 ];
				kit.quadFacing( V( sZ, cm, yR - 0.12 ), V( sA + 0.3, cm, yR - 0.12 ), V( sA + 0.3, ae, ye - 0.12 ), V( sZ, ae, ye - 0.12 ), [ - up[ 0 ], - 1, - up[ 2 ] ] );
				kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
				kit.vdata = [ L, 1, 0.31, 0 ];

			}

			// the gable over the east wall, outside and in, down a little into the wings beside it
			for ( const [ sg, nrm ] of [ [ s0, [ - p.u[ 0 ], 0, - p.u[ 1 ] ] ], [ s1, [ p.u[ 0 ], 0, p.u[ 1 ] ] ] ] ) {

				kit.quadFacing( V( sg, cL, eT - 0.3 ), V( sg, cR, eT - 0.3 ), V( sg, cR, eT ), V( sg, cL, eT ), nrm );
				kit.quadFacing( V( sg, cL, eT ), V( sg, cR, eT ), V( sg, cm, yR ), V( sg, cm, yR ), nrm );

			}

			// the east wall on across the right wing's set-back (that wing ends short of it there)
			if ( cR > R ) {

				const q = at( ( s0 + s1 ) / 2, ( R + cR ) / 2 ), h = eT - gE + 0.3, la = cR - R + 0.02;
				kit.vdata = [ E.depth, 1, 0.31, 0 ];
				kit.box( q[ 0 ], gE - 0.3 + h / 2, q[ 1 ], E.depth, h, la, Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), 'bottom' );
				this.colliders.addBox( new Vector3( q[ 0 ], gE - 0.3 + h / 2, q[ 1 ] ), new Vector3( E.depth / 2, h / 2, la / 2 ), Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), { walkable: false, tag: 'house' } );

			}

			// cross beams under the boards
			kit.color = srgbToLinear( [ 0.62, 0.45, 0.3 ] );
			kit.vdata = [ 0, 0, 0.53, 4 ];
			for ( let k = 1; k < 5; k ++ ) {

				const sb = s1 + ( sZ - s1 ) * k / 5, q = at( sb, cm );
				kit.box( q[ 0 ], eT - 0.08, q[ 1 ], 0.14, 0.16, cR - cL, Math.atan2( - p.u[ 1 ], p.u[ 0 ] ) );

			}

			kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
			kit.vdata = [ L, 1, 0.31, 0 ];
			// on its court side a ring of rough voussoirs round the arch, as the night photo shows it
			const sk2 = this.stoneWalls, hs = ( k ) => { const x = Math.sin( k * 12.9898 + 7.3 ) * 43758.5453; return x - Math.floor( x ); };
			sk2.vdata = [ 17.3, 0.6, 0, 0 ];
			const NV = 21, sF = s1 + 0.04;
			for ( let k = 0; k < NV; k ++ ) {

				const g = 0.012 / r2, t0 = Math.PI * k / NV + ( k ? g : 0 ), t1 = Math.PI * ( k + 1 ) / NV - ( k < NV - 1 ? g : 0 ), W = 0.24 + 0.1 * hs( k );
				const qv = ( t, rr, ss ) => V( ss, c2 + Math.cos( t ) * rr, sp + Math.sin( t ) * rr );
				sk2.color = [ 1.0, 0.8, 0.6 ].map( ( v, i ) => ( v + ( [ 0.9, 0.84, 0.74 ][ i ] - v ) * hs( k + 0.5 ) * 0.4 ) * ( 0.72 + 0.38 * hs( k + 1.7 ) ) );
				sk2.quadFacing( qv( t0, r2, sF ), qv( t1, r2, sF ), qv( t1, r2 + W, sF ), qv( t0, r2 + W, sF ), inn );
				const tm = ( t0 + t1 ) / 2, rd = [ Math.cos( tm ), Math.sin( tm ) ], od = at( 0, rd[ 0 ] ), o0 = at( 0, 0 );
				sk2.quadFacing( qv( t0, r2 + W, s1 ), qv( t1, r2 + W, s1 ), qv( t1, r2 + W, sF ), qv( t0, r2 + W, sF ), [ od[ 0 ] - o0[ 0 ], rd[ 1 ], od[ 1 ] - o0[ 1 ] ] );

			}
			const m = at( ( s0 + s1 ) / 2, 0 ), y0 = sp + r2;
			this.colliders.addBox( new Vector3( m[ 0 ], ( y0 + eT ) / 2, m[ 1 ] ), new Vector3( E.depth / 2, ( eT - y0 ) / 2, R ), Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), { walkable: false, tag: 'house' } );

		}

		const sk = this.stoneWalls;
		sk.vdata = [ 17.3, 0.45, 0, 0 ];
		for ( let k = 0; k < 11; k ++ ) {

			const t0 = Math.PI * k / 11, t1 = Math.PI * ( k + 1 ) / 11, q = ( t, rr ) => V( s0 - 0.03, c2 + Math.cos( t ) * rr, sp + Math.sin( t ) * rr );
			sk.color = [ 0.95, 0.9, 0.82 ].map( ( v ) => v * ( 0.8 + 0.3 * ( ( k * 7919 ) % 11 ) / 11 ) );
			sk.quadFacing( q( t0, r2 ), q( t1, r2 ), q( t1, r2 + 0.26 ), q( t0, r2 + 0.26 ), out );

		}

		const win = ( a, y0, w, h, d, color ) => {

			const q = at( s0 - d / 2, a );
			kit.color = color;
			kit.vdata = [ 0, 0, 0.53, 4 ];
			kit.box( q[ 0 ], y0 + h / 2, q[ 1 ], w, h, d, Math.atan2( - p.n[ 1 ], p.n[ 0 ] ) );

		};
		win( c2, wy - 0.14, 0.9, 1.1, 0.08, srgbToLinear( [ 0.72, 0.7, 0.64 ] ) );
		win( c2, wy, 0.6, 0.82, 0.1, srgbToLinear( [ 0.08, 0.09, 0.1 ] ) );
		// solid beside the arch
		for ( const [ a0, a1 ] of [ [ - R, c2 - r2 ], [ c2 + r2, R ] ] ) {

			if ( a1 - a0 < 0.05 ) continue;
			const m = at( ( s0 + s1 ) / 2, ( a0 + a1 ) / 2 );
			this.colliders.addBox( new Vector3( m[ 0 ], ( gE - 0.3 + eT ) / 2, m[ 1 ] ), new Vector3( E.depth / 2, ( eT - gE + 0.3 ) / 2, ( a1 - a0 ) / 2 ), Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), { walkable: false, tag: 'house' } );

		}

	}

	if ( O.ring ) {

		// bare voussoirs round each face's arch, and stones down its jambs (photo references/...-1336-75eb9309-...):
		// rough brownish-grey stones of uneven length and depth, standing a little proud of the wall, light mortar
		// showing in the joints between them (the plaster behind)
		const sk = this.stoneWalls, PROUD = 0.05, GAP = 0.012;
		sk.vdata = [ 17.3, 0.6, 0, 0 ];
		const hash = ( k ) => { const x = Math.sin( k * 12.9898 + 4.1 ) * 43758.5453; return x - Math.floor( x ); };
		const tone = ( k ) => {

			// (brown, some greyer, some darker)
			const g = hash( k + 0.5 ), f = 0.72 + 0.38 * hash( k + 1.7 );
			return O.ring.map( ( v, i ) => ( v + ( [ 0.9, 0.84, 0.74 ][ i ] - v ) * g * 0.35 ) * f );

		};
		const NH = 17; // (stones in each half of the arch: narrow, as the photo has them)
		for ( const [ s, dir ] of faces ) {

			const sF = s + dir * PROUD, sW = s + dir * 0.005, facing = [ p.u[ 0 ] * dir, 0, p.u[ 1 ] * dir ];
			// a point on the arch at a, pushed out from its arc's centre by d, on the face plane sp
			const q = ( a, d, sp ) => {

				const cx = Math.sign( a || 1 ) * ( R - r ), y = rise( a ), l = Math.hypot( a - cx, y ) || 1;
				const P = at( sp, a + ( a - cx ) / l * d );
				return [ P[ 0 ], springAt( s ) + y + y / l * d, P[ 1 ] ];

			};
			const th = Math.acos( ( r - R ) / r );
			for ( const half of [ - 1, 1 ] ) {

				// (by angle round its arc, each stone's share uneven)
				const shares = [];
				for ( let k = 0; k < NH; k ++ ) shares.push( 0.75 + 0.5 * hash( k * 3 + half * 31 + dir * 7 ) );
				const tot = shares.reduce( ( x, y ) => x + y, 0 );
				let t = 0;
				for ( let k = 0; k < NH; k ++ ) {

					const id = k * 3 + half * 31 + dir * 7;
					const t0 = t / tot, t1 = ( t + shares[ k ] ) / tot;
					t += shares[ k ];
					const A = ( tt ) => half * ( R - r + r * Math.cos( tt * th ) );
					// (a joint's width cut from each end; the crown's two stones meet without a gap)
					const g0 = k === 0 ? 0 : GAP / r, g1 = k === NH - 1 ? 0 : GAP / r;
					const a0 = A( t0 + g0 / th ), a1 = A( t1 - g1 / th ), W = 0.24 + 0.1 * hash( id + 9.3 );
					sk.color = tone( id );
					sk.quadFacing( q( a0, 0, sF ), q( a1, 0, sF ), q( a1, W, sF ), q( a0, W, sF ), facing );
					// its outer edge and its underside, back to the wall
					const outer = q( ( a0 + a1 ) / 2, 1, s ), inner = q( ( a0 + a1 ) / 2, 0, s ), rd = [ outer[ 0 ] - inner[ 0 ], outer[ 1 ] - inner[ 1 ], outer[ 2 ] - inner[ 2 ] ];
					sk.quadFacing( q( a0, W, sW ), q( a1, W, sW ), q( a1, W, sF ), q( a0, W, sF ), rd );
					sk.quadFacing( q( a0, 0, sW ), q( a1, 0, sW ), q( a1, 0, sF ), q( a0, 0, sF ), [ - rd[ 0 ], - rd[ 1 ], - rd[ 2 ] ] );

				}

			}

			// the jambs: stones stacked from the ground to the springing, alternately wider and narrower
			for ( const side of [ - 1, 1 ] ) {

				const y0 = gEnd( s ) - 0.1, y1 = springAt( s );
				let y = y0, k = 0;
				while ( y < y1 - 0.05 ) {

					const id = 500 + side * 40 + dir * 90 + k, h = Math.min( y1 - y, 0.3 + 0.18 * hash( id ) ), W = k % 2 ? 0.24 : 0.34;
					const top = y + h - ( y + h < y1 - 0.01 ? GAP : 0 );
					const P0 = at( sF, side * R ), P1 = at( sF, side * ( R + W ) ), B0 = at( sW, side * ( R + W ) );
					sk.color = tone( id );
					sk.quadFacing( [ P0[ 0 ], y, P0[ 1 ] ], [ P1[ 0 ], y, P1[ 1 ] ], [ P1[ 0 ], top, P1[ 1 ] ], [ P0[ 0 ], top, P0[ 1 ] ], facing );
					sk.quadFacing( [ P1[ 0 ], y, P1[ 1 ] ], [ B0[ 0 ], y, B0[ 1 ] ], [ B0[ 0 ], top, B0[ 1 ] ], [ P1[ 0 ], top, P1[ 1 ] ], [ p.n[ 0 ] * side, 0, p.n[ 1 ] * side ] );
					y += h;
					k ++;

				}

			}

		}

	}

	if ( O.eastStair ) this[ O.eastStair ]( at, - L / 2 );
	if ( O.front ) this[ O.front ]( { at, L, R, top, crown: springAt( L / 2 ) + crown, kit, n: p.n } );

	if ( stone ) {

		// a ring of paler dressed stone round each face's arch, and on the face toward the Largo (-u) a small
		// pair of narrow openings under the eaves
		kit.color = [ 1.45, 1.25, 0.95 ];
		const ring = ( s, dir ) => {

			for ( let k = 0; k < 12; k ++ ) {

				const t0 = Math.PI * k / 12, t1 = Math.PI * ( k + 1 ) / 12, o = dir * 0.03;
				const q = ( t, r ) => { const P = at( s + o, Math.cos( t ) * r ); return [ P[ 0 ], spring + Math.sin( t ) * r, P[ 1 ] ]; };
				kit.quadFacing( q( t0, R ), q( t1, R ), q( t1, R + 0.32 ), q( t0, R + 0.32 ), [ p.u[ 0 ] * dir, 0, p.u[ 1 ] * dir ] );

			}

		};
		ring( - L / 2, - 1 );
		ring( L / 2, 1 );
		const facing = [ - p.u[ 0 ], 0, - p.u[ 1 ] ];
		const roundHead = ( a, k, y0, ys, w ) => {

			// an opening's flat shape, round-headed: from y0 up to its springing ys, a half disc over it
			const q = ( da, y ) => { const P = at( - L / 2 - k, a + da ); return [ P[ 0 ], y, P[ 1 ] ]; };
			kit.quadFacing( q( - w / 2, y0 ), q( w / 2, y0 ), q( w / 2, ys ), q( - w / 2, ys ), facing );
			for ( let i = 0; i < 8; i ++ ) {

				const t0 = Math.PI * i / 8, t1 = Math.PI * ( i + 1 ) / 8, e = q( Math.cos( t1 ) * w / 2, ys + Math.sin( t1 ) * w / 2 );
				kit.quadFacing( q( 0, ys ), q( Math.cos( t0 ) * w / 2, ys + Math.sin( t0 ) * w / 2 ), e, e, facing );

			}

		};
		for ( const a of [ - 0.2, 0.2 ] ) {

			const y = top - 1.35;
			kit.color = [ 1.45, 1.25, 0.95 ];
			roundHead( a, 0.03, y - 0.06, y + 0.5, 0.34 ); // the dressed stone round it
			kit.color = [ 0.04, 0.04, 0.04 ];
			roundHead( a, 0.05, y, y + 0.48, 0.18 );

		}

	}

	// its roof: a gable along the passage, eaves over the wings' walls
	roof.color = [ 1, 1, 1 ];
	roof.vdata = [ rand(), 0.5, 0, 0 ];
	const RISE = 1.0, ridge = [ at( sB, 0 ), at( L / 2, 0 ) ];
	if ( O.court ) {

		// with a court the house over the west arch stands on its own over the wings: from the court's set-back
		// wall on the left to the front's end on the right (_cadeiaFront), only as deep as the arch's body;
		// plain walls round it (the wings hide their feet), a gable roof across it, eaves front and back
		const aL = - R - ( O.court.left || 0 ), aR = O.front ? 3.1 : R, sm = ( sB + L / 2 ) / 2, RR = 0.75, OV = 0.3;
		const V = ( s, a, y ) => { const q = at( s, a ); return [ q[ 0 ], y, q[ 1 ] ]; };
		const gnd = Math.min( ...[ [ sB, aL ], [ L / 2, aL ], [ sB, aR ], [ L / 2, aR ] ].map( ( [ s, a ] ) => T.heightAt( ...at( s, a ) ) ) ) - 0.3;
		kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
		kit.vdata = [ L, 1, 0.31, 0 ];
		const wall = ( s0, a0, s1, a1, nrm ) => {

			const len = Math.hypot( s1 - s0, a1 - a0 );
			kit.quadFacing( V( s0, a0, gnd ), V( s1, a1, gnd ), V( s1, a1, top ), V( s0, a0, top ), nrm, [ [ 0, gnd - g ], [ len, gnd - g ], [ len, top - g ], [ 0, top - g ] ] );

		};
		const bu = [ - p.u[ 0 ], 0, - p.u[ 1 ] ], fu = [ p.u[ 0 ], 0, p.u[ 1 ] ], ln = [ - p.n[ 0 ], 0, - p.n[ 1 ] ], rn = [ p.n[ 0 ], 0, p.n[ 1 ] ];
		wall( sB, aL, sB, - R, bu );
		wall( sB, R, sB, aR, bu );
		wall( sB, aL, L / 2, aL, ln );
		wall( L / 2, aL, L / 2, - R, fu );
		// (the front's last 0.6 m on the right is _cadeiaFront's)
		wall( sB, aR, L / 2 - ( O.front ? 0.6 : 0 ), aR, rn );
		// the gables
		for ( const [ a, nrm ] of [ [ aL, ln ], [ aR, rn ] ] ) kit.quadFacing( V( sB, a, top ), V( L / 2, a, top ), V( sm, a, top + RR ), V( sm, a, top + RR ), nrm );
		for ( const [ se, dir ] of [ [ sB - OV, - 1 ], [ L / 2 + OV, 1 ] ] ) {

			// (each slope a little past the ridge, so no seam shows along it; over the walls' tops)
			const ye = top + 0.04 - OV * RR / ( sm - sB ), w = aR - aL + 2 * OV;
			roof.quadFacing( V( sm - dir * 0.08, aL - OV, top + RR + 0.05 ), V( sm - dir * 0.08, aR + OV, top + RR + 0.05 ), V( se, aR + OV, ye ), V( se, aL - OV, ye ), [ p.u[ 0 ] * dir * 0.7, 1, p.u[ 1 ] * dir * 0.7 ], [ [ 0, 0 ], [ w, 0 ], [ w, sm - sB + OV ], [ 0, sm - sB + OV ] ] );
			roof.quadFacing( V( se, aL - OV, ye ), V( se, aR + OV, ye ), V( se, aR + OV, ye - 0.1 ), V( se, aL - OV, ye - 0.1 ), [ p.u[ 0 ] * dir, 0, p.u[ 1 ] * dir ], [ [ 0, 0 ], [ w, 0 ], [ w, 0.1 ], [ 0, 0.1 ] ] );

		}

		// solid either side of the arch (the wings stand back from the court, so not under it), the arch's sides
		// walled up to its springing
		for ( const [ a0, a1 ] of [ [ aL, - R ], [ R, aR ] ] ) {

			const m = at( sm, ( a0 + a1 ) / 2 );
			this.colliders.addBox( new Vector3( m[ 0 ], ( gnd + top ) / 2, m[ 1 ] ), new Vector3( ( L / 2 - sB ) / 2, ( top - gnd ) / 2, ( a1 - a0 ) / 2 ), Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), { walkable: false, tag: 'house' } );

		}

		for ( const side of [ - 1, 1 ] ) {

			const a = side * R, y1 = Math.max( springAt( sB ), springAt( L / 2 ) ) + 0.05, len = L / 2 - sB;
			kit.quadFacing( V( sB, a, gnd ), V( L / 2, a, gnd ), V( L / 2, a, y1 ), V( sB, a, y1 ), [ - p.n[ 0 ] * side, 0, - p.n[ 1 ] * side ], [ [ 0, gnd - g ], [ len, gnd - g ], [ len, y1 - g ], [ 0, y1 - g ] ] );

		}

	}

	for ( const side of O.court ? [] : [ - 1, 1 ] ) {

		const e0 = at( sB, side * ( R + 0.35 ) ), e1 = at( L / 2, side * ( R + 0.35 ) );
		roof.quadFacing( [ ridge[ 0 ][ 0 ], top + RISE, ridge[ 0 ][ 1 ] ], [ ridge[ 1 ][ 0 ], top + RISE, ridge[ 1 ][ 1 ] ], [ e1[ 0 ], top - 0.1, e1[ 1 ] ], [ e0[ 0 ], top - 0.1, e0[ 1 ] ],
			[ p.n[ 0 ] * side * 0.7, 1, p.n[ 1 ] * side * 0.7 ], [ [ 0, 0 ], [ L, 0 ], [ L, R + 0.6 ], [ 0, R + 0.6 ] ] );

	}

	// the body over the passage, solid from its crown up (in steps along a sloping vault)
	const STEPS = O.spring ? 4 : 1;
	for ( let i = 0; i < STEPS; i ++ ) {

		const s0 = sB + ( L / 2 - sB ) * i / STEPS, s1 = s0 + ( L / 2 - sB ) / STEPS, mid = at( ( s0 + s1 ) / 2, 0 );
		const y0 = O.spring ? Math.max( archY( 0, s0 ), archY( 0, s1 ) ) : spring;
		this.colliders.addBox( new Vector3( mid[ 0 ], ( y0 + top ) / 2, mid[ 1 ] ), new Vector3( ( s1 - s0 ) / 2, ( top - y0 ) / 2, R ), Math.atan2( - p.u[ 1 ], p.u[ 0 ] ), { walkable: false, tag: 'house' } );

	}

	if ( O.court?.fit ) this[ O.court.fit ]( { at, L, R, sW: sB, sE: - L / 2 + ( O.east ? O.east.depth : 0 ), u: p.u, n: p.n, left: O.court.left || 0, right: O.court.right || 0 } );

};

// the Arco da Cadeia's face up the travessa (photo references/...-1336-75eb9309-...): over the arch, a little to
// its left, a Gothic window of two pointed lights, leaded, in a frame of grey stone; to its right the upper
// floor's door in a stone frame, a carved stone of arms over it, the outside stair up to it (_cadeiaStair)
Town.prototype._cadeiaFront = function ( { at, L, R, top, crown, kit, n } ) {

	const yaw = Math.atan2( - n[ 1 ], n[ 0 ] ), face = L / 2;
	// the front goes on past the arch's right jamb, under the door (where the stair will come up to it)
	const E = 3.1, mid = at( face - 0.3, ( R + E ) / 2 ), g = this.terrain.heightAt( ...at( face, R ) ) - 0.3;
	kit.color = srgbToLinear( [ 0.93, 0.92, 0.89 ] );
	kit.vdata = [ E - R, 1, 0.37, 0 ];
	kit.box( mid[ 0 ], ( g + top ) / 2, mid[ 1 ], E - R, top - g, 0.6, yaw, 'bottom' );
	const STONE = srgbToLinear( [ 0.7, 0.68, 0.63 ] ), GLASS = srgbToLinear( [ 0.09, 0.1, 0.11 ] ), LEAD = srgbToLinear( [ 0.3, 0.31, 0.3 ] );
	const WOOD = srgbToLinear( [ 0.42, 0.26, 0.22 ] ), IRON = srgbToLinear( [ 0.06, 0.05, 0.05 ] );
	// a flat-painted box on the face, across a0..a1, y0..y1, standing proud of it
	const part = ( a0, a1, y0, y1, proud, c ) => {

		const P = at( face + proud / 2, ( a0 + a1 ) / 2 );
		kit.color = c;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		kit.box( P[ 0 ], ( y0 + y1 ) / 2, P[ 1 ], a1 - a0, y1 - y0, proud, yaw, 'bottom' );

	};
	// a pointed head over [a-w/2, a+w/2] springing at y: in upright slices, each up to the head's line
	const pointed = ( a, w, y0, ys, proud, c, N = 10 ) => {

		const rr = w * 0.8, h = ( x ) => ys + Math.sqrt( Math.max( 0, rr * rr - ( Math.abs( x ) + rr - w / 2 ) ** 2 ) );
		for ( let k = 0; k < N; k ++ ) {

			const x0 = - w / 2 + w * k / N, x1 = x0 + w / N;
			part( a + x0, a + x1, y0, h( ( x0 + x1 ) / 2 ), proud, c );

		}

	};
	// the window: its stone frame round both lights, the lights, the lead's diamonds across them
	const wa = - 0.8, sill = crown + 1.75, LW = 0.38, LH = 0.72;
	pointed( wa, 2 * LW + 0.5, sill - 0.12, sill + 0.4, 0.06, STONE, 14 );
	part( wa - LW - 0.3, wa + LW + 0.3, sill - 0.16, sill - 0.04, 0.16, STONE );
	for ( const d of [ - 1, 1 ] ) {

		const la = wa + d * ( LW / 2 + 0.06 );
		pointed( la, LW, sill, sill + LH, 0.08, GLASS );
		for ( let i = 1; i < 6; i ++ ) part( la - LW / 2, la + LW / 2, sill + i * 0.16 - 0.007, sill + i * 0.16 + 0.007, 0.09, LEAD );
		part( la - 0.007, la + 0.007, sill, sill + LH + 0.1, 0.09, LEAD );

	}

	// the door, its stone frame and step, studs on its boards
	const da = 1.9, dy = crown + 1.6, DW = 0.9, DH = 1.9, F = 0.16;
	part( da - DW / 2 - F, da + DW / 2 + F, dy + DH, dy + DH + F, 0.1, STONE );
	for ( const d of [ - 1, 1 ] ) part( da + d * ( DW / 2 + F / 2 ) - F / 2, da + d * ( DW / 2 + F / 2 ) + F / 2, dy - 0.05, dy + DH, 0.1, STONE );
	part( da - DW / 2, da + DW / 2, dy, dy + DH, 0.05, WOOD );
	for ( let i = 1; i < 4; i ++ ) part( da - DW / 2 + DW * i / 4 - 0.008, da - DW / 2 + DW * i / 4 + 0.008, dy, dy + DH, 0.06, srgbToLinear( [ 0.3, 0.18, 0.15 ] ) );
	for ( const y of [ 0.35, 1.0, 1.65 ] ) for ( let i = 0; i < 4; i ++ ) {

		const x = da - DW / 2 + DW * ( i + 0.5 ) / 4;
		part( x - 0.02, x + 0.02, dy + y - 0.02, dy + y + 0.02, 0.075, IRON );

	}

	// the stone of arms over the door: a shield in a squared frame, worn smooth
	const sy = dy + DH + 0.35;
	part( da - 0.26, da + 0.26, sy, sy + 0.62, 0.05, STONE );
	part( da - 0.15, da + 0.15, sy + 0.1, sy + 0.38, 0.08, srgbToLinear( [ 0.66, 0.63, 0.58 ] ) );
	this._cadeiaStair( at, face, dy );

};

// the outside stair up to the Arco da Cadeia's upper door (photo references/...-1336-75eb9309-...): a landing
// before the door, on stepped stone corbels where it reaches out over the arch; from it the flight down the
// travessa against the house on the right, steepest at the top, its open side a solid white wall capped a
// hand over the steps in brown stone, sweeping down to the street. x along that house's front (down the stair),
// q out from it toward the street
Town.prototype._cadeiaStair = function ( at, face, H ) {

	const T = this.terrain, kit = this.walls;
	const F0 = [ 52.2, - 11.9 ], F1 = [ 36.9, - 16.2 ], FL = Math.hypot( F1[ 0 ] - F0[ 0 ], F1[ 1 ] - F0[ 1 ] );
	const v = [ ( F1[ 0 ] - F0[ 0 ] ) / FL, ( F1[ 1 ] - F0[ 1 ] ) / FL ], c = at( 0, 0 ), mid = at( face + 2, 0 );
	let w = [ v[ 1 ], - v[ 0 ] ];
	if ( ( mid[ 0 ] - F0[ 0 ] ) * w[ 0 ] + ( mid[ 1 ] - F0[ 1 ] ) * w[ 1 ] < 0 ) w = [ - w[ 0 ], - w[ 1 ] ];
	const P = ( x, q ) => [ F0[ 0 ] + v[ 0 ] * x + w[ 0 ] * q, F0[ 1 ] + v[ 1 ] * x + w[ 1 ] * q ];
	const yaw = Math.atan2( - v[ 1 ], v[ 0 ] );
	// where the arch's front crosses the house's front
	const U = [ at( 1, 0 )[ 0 ] - c[ 0 ], at( 1, 0 )[ 1 ] - c[ 1 ] ];
	const xf = ( face - ( ( F0[ 0 ] - c[ 0 ] ) * U[ 0 ] + ( F0[ 1 ] - c[ 1 ] ) * U[ 1 ] ) ) / ( v[ 0 ] * U[ 0 ] + v[ 1 ] * U[ 1 ] );
	const WHITE = srgbToLinear( [ 0.92, 0.91, 0.88 ] ), STEP = srgbToLinear( [ 0.6, 0.57, 0.52 ] ), NOSE = srgbToLinear( [ 0.5, 0.32, 0.24 ] );
	const CORBEL = srgbToLinear( [ 0.66, 0.63, 0.57 ] );
	const ground = ( x, q ) => T.heightAt( ...P( x, q ) );
	// a box in the stair's frame; plaster (whitewash) or painted flat; solid to the player, or walkable on top
	const box = ( x0, x1, q0, q1, y0, y1, color, { plaster = false, walk = null } = {} ) => {

		const [ px, pz ] = P( ( x0 + x1 ) / 2, ( q0 + q1 ) / 2 );
		kit.color = color;
		kit.vdata = plaster ? [ x1 - x0, 1, 0.41, 0 ] : [ 0, 0, 0.53, 4 ];
		kit.box( px, ( y0 + y1 ) / 2, pz, x1 - x0, y1 - y0, q1 - q0, yaw, 'bottom' );
		if ( walk !== null ) this.colliders.addBox( new Vector3( px, ( y0 + y1 ) / 2, pz ), new Vector3( ( x1 - x0 ) / 2, ( y1 - y0 ) / 2, ( q1 - q0 ) / 2 ), yaw, { walkable: walk, tag: 'stair' } );

	};

	// the landing: from a little into the arch's front (its edge askew to it) out over the arch's right side
	const QW = 1.1, QP = 1.32, QL = 1.85, X0 = xf - 0.45, XL = xf + 1.3, gL = ground( xf + 0.6, 0.6 ) - 0.3;
	box( X0, XL, - 0.1, QP, gL, H - 0.2, WHITE, { plaster: true, walk: false } );
	box( X0, XL, - 0.1, QL, H - 0.2, H, STEP, { walk: true } );
	box( XL - 0.04, XL + 0.01, QP, QL, H - 0.2, H + 0.01, NOSE );
	// its edge in brown stone, no parapet (as the photo shows it)
	box( X0, XL, QL - 0.04, QL + 0.02, H - 0.2, H + 0.02, NOSE );
	// the corbels under it, each course reaching less far out
	for ( let k = 0; k < 3; k ++ ) box( xf - 0.2, XL - 0.05, QP, QL - 0.05 - k * 0.2, H - 0.42 - k * 0.22, H - 0.2 - k * 0.22, CORBEL );
	// a white block on the landing's outer end over the corbels (photo -1336-), its top rounded off a little
	box( xf - 0.3, xf + 0.75, QL - 0.55, QL + 0.02, H, H + 0.62, WHITE, { plaster: true, walk: false } );
	box( xf - 0.27, xf + 0.72, QL - 0.52, QL - 0.01, H + 0.62, H + 0.68, WHITE, { plaster: true } );

	// the flight: from the landing down, each tread a little longer than the one above
	const RISE = 0.19, xs = [ XL ], tops = [];
	for ( let k = 0; k < 40; k ++ ) {

		const run = Math.min( 0.36, 0.25 + 0.012 * k ), x0 = xs[ k ], top = H - RISE * ( k + 1 );
		// (it stops about a metre over the lane, onto the raised ground before the house's white door: photo -1336-)
		if ( top < ground( x0 + run / 2, QW / 2 ) + 0.95 ) break;
		xs.push( x0 + run );
		tops.push( top );

	}

	const N = tops.length, xEnd = xs[ N ];
	for ( let k = 0; k < N; k ++ ) {

		const x0 = xs[ k ], x1 = xs[ k + 1 ], foot = Math.min( ground( x0, 0 ), ground( x1, QP ) ) - 0.3;
		box( x0 - 0.01, x1, - 0.1, QW, foot, tops[ k ], STEP, { walk: true } );
		box( x1 - 0.05, x1 + 0.005, 0, QW, tops[ k ] - 0.04, tops[ k ] + 0.005, NOSE );

	}

	// the open side: its top running down along the nosings, the outer face whitewashed down to the ground (the
	// sweep the photo shows), capped in brown stone
	const yT = ( k ) => H - RISE * k + 0.08;
	const quad = ( a, b, cc, d, facing, color, uvs ) => {

		kit.color = color;
		kit.vdata = uvs ? [ xEnd - XL, 1, 0.41, 0 ] : [ 0, 0, 0.53, 4 ];
		kit.quadFacing( a, b, cc, d, facing, uvs );

	};
	const out = [ w[ 0 ], 0, w[ 1 ] ], inn = [ - w[ 0 ], 0, - w[ 1 ] ];
	for ( let k = 0; k < N; k ++ ) {

		const x0 = xs[ k ], x1 = xs[ k + 1 ], y0 = yT( k ), y1 = yT( k + 1 );
		const g0 = ground( x0, QP + 0.2 ) - 0.3, g1 = ground( x1, QP + 0.2 ) - 0.3;
		const A = P( x0, QP ), B = P( x1, QP ), Ai = P( x0, QW ), Bi = P( x1, QW );
		quad( [ A[ 0 ], g0, A[ 1 ] ], [ B[ 0 ], g1, B[ 1 ] ], [ B[ 0 ], y1, B[ 1 ] ], [ A[ 0 ], y0, A[ 1 ] ], out, WHITE,
			[ [ x0 - XL, g0 - H ], [ x1 - XL, g1 - H ], [ x1 - XL, y1 - H ], [ x0 - XL, y0 - H ] ] );
		quad( [ Ai[ 0 ], tops[ k ], Ai[ 1 ] ], [ Bi[ 0 ], tops[ k ], Bi[ 1 ] ], [ Bi[ 0 ], y1, Bi[ 1 ] ], [ Ai[ 0 ], y0, Ai[ 1 ] ], inn, WHITE,
			[ [ x0 - XL, tops[ k ] - H ], [ x1 - XL, tops[ k ] - H ], [ x1 - XL, y1 - H ], [ x0 - XL, y0 - H ] ] );
		// the cap, a little proud of both faces
		const C0 = P( x0, QW - 0.03 ), C1 = P( x1, QW - 0.03 ), D0 = P( x0, QP + 0.03 ), D1 = P( x1, QP + 0.03 );
		quad( [ C0[ 0 ], y0 + 0.07, C0[ 1 ] ], [ C1[ 0 ], y1 + 0.07, C1[ 1 ] ], [ D1[ 0 ], y1 + 0.07, D1[ 1 ] ], [ D0[ 0 ], y0 + 0.07, D0[ 1 ] ], [ 0, 1, 0 ], NOSE );
		for ( const [ E0, E1, f ] of [ [ C0, C1, inn ], [ D0, D1, out ] ] ) quad( [ E0[ 0 ], y0 - 0.01, E0[ 1 ] ], [ E1[ 0 ], y1 - 0.01, E1[ 1 ] ], [ E1[ 0 ], y1 + 0.07, E1[ 1 ] ], [ E0[ 0 ], y0 + 0.07, E0[ 1 ] ], f, NOSE );
		const [ px, pz ] = P( ( x0 + x1 ) / 2, ( QW + QP ) / 2 );
		this.colliders.addBox( new Vector3( px, ( g0 + y0 ) / 2, pz ), new Vector3( ( x1 - x0 ) / 2, ( y0 - g0 ) / 2, ( QP - QW ) / 2 ), yaw, { walkable: false, tag: 'stair' } );

	}

	// its end, a thick square end about a metre high over the lane
	const E0 = P( xEnd, QW - 0.03 ), E1 = P( xEnd, QP + 0.03 ), gE = ground( xEnd, QP ) - 0.3, yE = yT( N ) + 0.07;
	quad( [ E0[ 0 ], gE, E0[ 1 ] ], [ E1[ 0 ], gE, E1[ 1 ] ], [ E1[ 0 ], yE, E1[ 1 ] ], [ E0[ 0 ], yE, E0[ 1 ] ], [ v[ 0 ], 0, v[ 1 ] ], WHITE, [ [ 0, gE - H ], [ 0.3, gE - H ], [ 0.3, yE - H ], [ 0, yE - H ] ] );

	// below it the raised ground before the house (photo -1336-): mossy cobbles from the last step's level sloping
	// down along the house's front to the lane, edged on the lane's side by rough grey stones
	const RAMP = 3.6, xR = xEnd + RAMP, yR0 = tops[ N - 1 ], yR1 = ground( xR, QP ) + 0.06;
	const yRamp = ( x ) => yR0 + ( yR1 - yR0 ) * smoothstep01( 0, 1, ( x - xEnd ) / RAMP );
	const MOSS = srgbToLinear( [ 0.5, 0.52, 0.44 ] ), ROUGH = srgbToLinear( [ 0.6, 0.59, 0.55 ] );
	for ( let i = 0; i < 9; i ++ ) {

		const x0 = xEnd + RAMP * i / 9 - ( i ? 0 : 0.01 ), x1 = xEnd + RAMP * ( i + 1 ) / 9, y0 = yRamp( x0 ), y1 = yRamp( x1 );
		const A = P( x0, - 0.1 ), B = P( x1, - 0.1 ), Cc = P( x1, QP ), D = P( x0, QP );
		quad( [ A[ 0 ], y0, A[ 1 ] ], [ B[ 0 ], y1, B[ 1 ] ], [ Cc[ 0 ], y1, Cc[ 1 ] ], [ D[ 0 ], y0, D[ 1 ] ], [ 0, 1, 0 ], MOSS );
		const g0 = ground( x0, QP + 0.2 ) - 0.3, g1 = ground( x1, QP + 0.2 ) - 0.3;
		if ( i ) quad( [ D[ 0 ], g0, D[ 1 ] ], [ Cc[ 0 ], g1, Cc[ 1 ] ], [ Cc[ 0 ], y1 + 0.04, Cc[ 1 ] ], [ D[ 0 ], y0 + 0.04, D[ 1 ] ], out, ROUGH );
		const [ px, pz ] = P( ( x0 + x1 ) / 2, QP / 2 ), yc = ( y0 + y1 ) / 2;
		this.colliders.addBox( new Vector3( px, yc - 0.5, pz ), new Vector3( ( x1 - x0 ) / 2 + 0.01, 0.5, QP / 2 + 0.05 ), yaw, { walkable: true, tag: 'stair' } );

	}

	// the house's white double door at the top of it, in a frame of grey stone, a stone sill
	{

		const DX = xEnd + 0.35, DW = 1.4, DH = 2.35, F = 0.24, yd = yRamp( DX + DW / 2 ) + 0.06, FR = srgbToLinear( [ 0.68, 0.66, 0.6 ] );
		const DOOR = srgbToLinear( [ 0.86, 0.86, 0.83 ] ), LINE = srgbToLinear( [ 0.62, 0.62, 0.6 ] );
		box( DX - F, DX, - 0.1, 0.06, yd - 0.06, yd + DH + F, FR );
		box( DX + DW, DX + DW + F, - 0.1, 0.06, yd - 0.06, yd + DH + F, FR );
		box( DX - F, DX + DW + F, - 0.1, 0.06, yd + DH, yd + DH + F, FR );
		box( DX - F, DX + DW + F, - 0.1, 0.12, yd - 0.08, yd, FR );
		box( DX, DX + DW, - 0.1, 0.02, yd, yd + DH, DOOR );
		for ( let k = 1; k < 8; k ++ ) box( DX + DW * k / 8 - 0.007, DX + DW * k / 8 + 0.007, - 0.1, 0.03, yd, yd + DH, k === 4 ? FR : LINE );
		// (a stone step before it, the frame's plinths standing out a little more)
		box( DX - F - 0.05, DX + DW + F + 0.05, - 0.1, 0.4, yd - 0.3, yd - 0.06, FR );
		for ( const x0 of [ DX - F - 0.03, DX + DW ] ) box( x0, x0 + F + 0.03, - 0.1, 0.1, yd - 0.06, yd + 0.5, FR );
		// up over the stair, the house's one window: white sashes of small panes in a thick frame of grey stone
		const WX = DX - 1.75, WW = 0.66, WH = 1.0, WY = yd + DH + 0.7, WF = 0.22;
		box( WX - WW / 2 - WF, WX + WW / 2 + WF, - 0.1, 0.07, WY - WF, WY + WH + WF, FR );
		box( WX - WW / 2, WX + WW / 2, - 0.1, 0.09, WY, WY + WH, srgbToLinear( [ 0.1, 0.11, 0.12 ] ) );
		for ( let k = 0; k <= 2; k ++ ) box( WX - WW / 2 + WW * k / 2 - 0.02, WX - WW / 2 + WW * k / 2 + 0.02, - 0.1, 0.1, WY, WY + WH, DOOR );
		for ( let k = 0; k <= 3; k ++ ) box( WX - WW / 2, WX + WW / 2, - 0.1, 0.1, WY + WH * k / 3 - 0.02, WY + WH * k / 3 + 0.02, DOOR );

	}

};

// the court between the Arco da Cadeia's arches (the night photo from under the west arch, references/
// ...-dentrodoarcodacadeia): open to the sky between the house over the west arch and the east wall, its floor
// the cobbles falling between the two (Walls lays them). On the right going down a raised terrace with two steps
// up at its near end, the Bar Arco da Cadeia's door just past them with a lantern over it, on the terrace a seat
// in an L with red cushions and a small black table, an iron railing along its edge; on the left the wall stands
// back behind a raised floor and a low wall to the east wall, cushions on it, a wooden door
Town.prototype._cadeiaCourt = function ( { at, L, R, sW, sE, u, n, left = 0, right = 0 } ) {

	const T = this.terrain, F = T.cadeia, kit = this.walls;
	if ( ! F ) return;
	const floorY = ( s ) => F.yE + ( F.yW - F.yE ) * ( s + L / 2 ) / L;
	const yaw = Math.atan2( - u[ 1 ], u[ 0 ] );
	const box = ( s0, s1, a0, a1, y0, y1, color, { plaster = false, walk = null } = {} ) => {

		const c = at( ( s0 + s1 ) / 2, ( a0 + a1 ) / 2 ), ls = Math.abs( s1 - s0 ), la = Math.abs( a1 - a0 );
		kit.color = color;
		kit.vdata = plaster ? [ ls, 1, 0.57, 0 ] : [ 0, 0, 0.53, 4 ];
		kit.box( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ], ls, y1 - y0, la, yaw, 'bottom' );
		if ( walk !== null ) this.colliders.addBox( new Vector3( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ] ), new Vector3( ls / 2, ( y1 - y0 ) / 2, la / 2 ), yaw, { walkable: walk, tag: 'house' } );

	};
	const STONE = srgbToLinear( [ 0.74, 0.7, 0.62 ] ), PALE = srgbToLinear( [ 0.82, 0.79, 0.72 ] ), WHITE = srgbToLinear( [ 0.92, 0.91, 0.88 ] );
	const RED = srgbToLinear( [ 0.62, 0.12, 0.1 ] ), DARK = srgbToLinear( [ 0.12, 0.08, 0.07 ] ), IRON = srgbToLinear( [ 0.05, 0.05, 0.05 ] );
	const WOOD = srgbToLinear( [ 0.36, 0.22, 0.14 ] ), CUSHION = srgbToLinear( [ 0.55, 0.3, 0.16 ] ), FRAME = srgbToLinear( [ 0.7, 0.68, 0.62 ] );
	// the terrace before the bar, on the right going down (+a), in the right wall's set-back (right): the way
	// through keeps the arch's width, turning a little right to the steps
	const Rr = R + right, t0 = sE + 0.1, t1 = - 1.0, A0 = 0.5 + right, yT = floorY( t1 ) + 0.42;
	box( t0, t1, A0, Rr + 0.05, floorY( t0 ) - 0.3, yT - 0.06, STONE, { walk: true } );
	box( t0, t1, A0 - 0.02, Rr + 0.05, yT - 0.06, yT, PALE, { walk: true } );
	// two steps up at its near end
	box( t1, t1 + 0.32, A0 + 0.15, Rr + 0.05, floorY( t1 ) - 0.3, yT - 0.14, STONE, { walk: true } );
	box( t1 + 0.32, t1 + 0.62, A0 + 0.15, Rr + 0.05, floorY( t1 + 0.4 ) - 0.3, Math.max( floorY( t1 + 0.62 ) + 0.02, yT - 0.28 ), STONE, { walk: true } );
	// an iron railing in an L round the seat: along its edge from the steps to its far end and across that to the
	// wall (as asked over screenshots: no wall there)
	{

		const r0 = t0 + 0.02, r1 = t1 - 0.04, ar = A0 + 0.03, HR = 0.9;
		box( r0, r1, ar - 0.025, ar + 0.025, yT + HR - 0.04, yT + HR, IRON );
		box( r0, r1, ar - 0.015, ar + 0.015, yT + 0.1, yT + 0.13, IRON );
		const NP = Math.round( ( r1 - r0 ) / 0.12 );
		for ( let k = 0; k <= NP; k ++ ) {

			const sk = r0 + ( r1 - r0 ) * k / NP, w = k % 8 === 0 || k === NP ? 0.03 : 0.012;
			box( sk - w, sk + w, ar - w, ar + w, yT, yT + HR, IRON );

		}

		const c = at( ( r0 + r1 ) / 2, ar );
		this.colliders.addBox( new Vector3( c[ 0 ], yT + HR / 2, c[ 1 ] ), new Vector3( ( r1 - r0 ) / 2, HR / 2, 0.04 ), yaw, { walkable: false, tag: 'rail' } );
		// and on round the far end to the wall, in an L round the seat
		const q0 = ar, q1 = Rr - 0.02, sr = r0;
		box( sr - 0.025, sr + 0.025, q0, q1, yT + HR - 0.04, yT + HR, IRON );
		box( sr - 0.015, sr + 0.015, q0, q1, yT + 0.1, yT + 0.13, IRON );
		const NQ = Math.round( ( q1 - q0 ) / 0.12 );
		for ( let k = 1; k <= NQ; k ++ ) {

			const ak = q0 + ( q1 - q0 ) * k / NQ, w = k === NQ ? 0.03 : 0.012;
			box( sr - w, sr + w, ak - w, ak + w, yT, yT + HR, IRON );

		}

		const ce = at( sr, ( q0 + q1 ) / 2 );
		this.colliders.addBox( new Vector3( ce[ 0 ], yT + HR / 2, ce[ 1 ] ), new Vector3( 0.04, HR / 2, ( q1 - q0 ) / 2 ), yaw, { walkable: false, tag: 'rail' } );

	}

	// on it a seat in an L along its edge and across its far end, red cushions on a whitewashed base, a small
	// black table before it (as marked on a screenshot over the night photo)
	{

		const S0 = t0 + 0.05, D = 0.46, H = 0.42, leg = 1.45, CUSH = RED, BASE = WHITE;
		// (along the edge, then across the far end to the wall)
		const parts = [ [ S0, S0 + leg, A0 + 0.06, A0 + 0.06 + D ], [ S0, S0 + D, A0 + 0.06 + D, Rr - 0.02 ] ];
		for ( const [ s0, s1, a0, a1 ] of parts ) {

			box( s0, s1, a0, a1, yT, yT + H - 0.08, BASE, { plaster: true, walk: true } );
			box( s0 + 0.02, s1 - 0.02, a0 + 0.02, a1 - 0.02, yT + H - 0.08, yT + H, CUSH );

		}

		const ts = S0 + D + 0.55, ta = A0 + D + 0.55;
		box( ts - 0.25, ts + 0.25, ta - 0.25, ta + 0.25, yT + 0.52, yT + 0.56, DARK );
		box( ts - 0.03, ts + 0.03, ta - 0.03, ta + 0.03, yT, yT + 0.52, DARK );
		box( ts - 0.18, ts + 0.18, ta - 0.18, ta + 0.18, yT, yT + 0.03, DARK );

	}

	// the bar's door in the right wall just past the top of the steps, in a stone frame, the lantern over it
	{

		const ds = t1 - 0.6, DW = 0.9, DH = 2.15, Fw = 0.15, aw = Rr - 0.02;
		box( ds - DW / 2 - Fw, ds + DW / 2 + Fw, aw - 0.06, aw + 0.02, yT, yT + DH + Fw, FRAME );
		box( ds - DW / 2, ds + DW / 2, aw - 0.08, aw - 0.04, yT, yT + DH, WOOD );
		const pW = at( ds, Rr );
		( this.extraLanterns ||= [] ).push( { px: pW[ 0 ], pz: pW[ 1 ], nx: - n[ 0 ], nz: - n[ 1 ], y: yT + DH + 0.75 } );

	}

	// on the left (-a) the wing's wall stands back (left); before it a raised floor, held up along the passage's
	// side by a low wall the whole way from the west arch to the east wall, cushions to sit on along its top near
	// the west arch; the wooden door in the wall behind, at the raised floor's level (the night photo)
	{

		// (the low wall's face a little behind the arch's side, its coping narrow)
		const l0 = sE, l1 = sW - 0.02, yL = floorY( sW ) + 0.4, aB = - R - left, aE = - R - 0.2, CW = 0.24;
		box( l0, l1, aB - 0.05, aE, floorY( l0 ) - 0.3, yL - 0.06, STONE, { walk: true } );
		box( l0, l1, aB - 0.05, aE - CW, yL - 0.06, yL - 0.01, srgbToLinear( [ 0.66, 0.63, 0.57 ] ) );
		box( l0, l1, aE - CW, aE + 0.02, yL - 0.06, yL, PALE, { walk: true } );
		for ( const cs of [ l1 - 0.5, l1 - 1.1, l1 - 1.7 ] ) box( cs - 0.24, cs + 0.24, aE - 0.42, aE - 0.02, yL, yL + 0.16, CUSHION );
		const dd = l1 - 0.9, DW = 0.85, DH = 2.0, aw = aB + 0.02;
		box( dd - DW / 2 - 0.12, dd + DW / 2 + 0.12, aw - 0.02, aw + 0.05, yL, yL + DH + 0.12, FRAME );
		box( dd - DW / 2, dd + DW / 2, aw + 0.03, aw + 0.07, yL, yL + DH, WOOD );

	}

	// the court's side walls plain cream, without the painted feet of the houses' outer fronts (night photo)
	for ( const side of [ - 1, 1 ] ) {

		const a = side < 0 ? - R - left + 0.01 : Rr - 0.01, A = at( sE, a ), B = at( sW, a ), y0 = floorY( sE ) - 0.4, y1 = floorY( sW ) + 3.2, len = sW - sE;
		kit.color = srgbToLinear( [ 0.9, 0.87, 0.8 ] );
		kit.vdata = [ len, 1, 0.63 + side * 0.1, 0 ];
		kit.quadFacing( [ A[ 0 ], y0, A[ 1 ] ], [ B[ 0 ], y0, B[ 1 ] ], [ B[ 0 ], y1, B[ 1 ] ], [ A[ 0 ], y1, A[ 1 ] ], [ - n[ 0 ] * side, 0, - n[ 1 ] * side ],
			[ [ 0, - 3 ], [ len, - 3 ], [ len, y1 - y0 - 3 ], [ 0, y1 - y0 - 3 ] ] );

	}

};

// the outside stair just below the Arco da Cadeia (photo from under the arch, references/...-1357-... from below):
// against the black-footed house on the right going down, climbing away from the arch to a landing at an
// upper door in that house's front; big worn steps of grey stone, the first a deep block; on the lane's side a
// whitewashed parapet over a black foot, its top capped in brown stone sloping up with the steps, its end past
// the landing squared with stone quoins, a flowerpot on it. s along the passage (east < 0), a across it
Town.prototype._cadeiaEastStair = function ( at, face ) {

	const T = this.terrain, kit = this.walls;
	const V = ( s, a, y ) => { const q = at( s, a ); return [ q[ 0 ], y, q[ 1 ] ]; };
	const P0 = at( 0, 0 ), P1 = at( 1, 0 ), u = [ P1[ 0 ] - P0[ 0 ], P1[ 1 ] - P0[ 1 ] ], Q1 = at( 0, 1 ), n = [ Q1[ 0 ] - P0[ 0 ], Q1[ 1 ] - P0[ 1 ] ];
	const yaw = Math.atan2( - u[ 1 ], u[ 0 ] );
	const STONE = srgbToLinear( [ 0.55, 0.54, 0.5 ] ), WHITE = srgbToLinear( [ 0.9, 0.89, 0.86 ] ), FOOT = srgbToLinear( [ 0.1, 0.1, 0.11 ] );
	const CAP = srgbToLinear( [ 0.5, 0.4, 0.33 ] ), QUOIN = srgbToLinear( [ 0.66, 0.6, 0.5 ] ), POT = srgbToLinear( [ 0.66, 0.34, 0.2 ] );
	// (the house's front, the stair's inner side, a little into it; the parapet's outer face, its inner)
	const AH = 2.62, AI = 1.45, AO = 1.2;
	const S0 = face - 1.5, BLOCK = 0.8, TREAD = 0.32, N = 5, RISE = 0.26, SE = S0 - BLOCK - N * TREAD, SL = SE - 1.2, SX = SL - 0.25;
	const g0 = T.heightAt( ...at( S0 - 0.4, ( AO + AH ) / 2 ) ), H = g0 + RISE * ( N + 2 );
	const ground = ( s ) => T.heightAt( ...at( s, AO - 0.2 ) );
	const box = ( s0, s1, a0, a1, y0, y1, color, { plaster = false, walk = null } = {} ) => {

		const c = at( ( s0 + s1 ) / 2, ( a0 + a1 ) / 2 );
		kit.color = color;
		kit.vdata = plaster ? [ Math.abs( s1 - s0 ), 1, 0.47, 0 ] : [ 0, 0, 0.53, 4 ];
		kit.box( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ], Math.abs( s1 - s0 ), y1 - y0, Math.abs( a1 - a0 ), yaw, 'bottom' );
		if ( walk !== null ) this.colliders.addBox( new Vector3( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ] ), new Vector3( Math.abs( s1 - s0 ) / 2, ( y1 - y0 ) / 2, Math.abs( a1 - a0 ) / 2 ), yaw, { walkable: walk, tag: 'stair' } );

	};
	const foot = Math.min( ground( S0 ), ground( SX ) ) - 0.3;
	// the steps: the first a deep block the parapet's width too, then the flight, then the landing
	box( S0 - BLOCK, S0, AO, AH, foot, g0 + RISE, STONE, { walk: true } );
	for ( let k = 0; k < N; k ++ ) box( S0 - BLOCK - TREAD * ( k + 1 ) - 0.01, S0 - BLOCK - TREAD * k, AI, AH, foot, g0 + RISE * ( k + 2 ), STONE, { walk: true } );
	box( SX, SE, AI, AH, foot, H, STONE, { walk: true } );
	// the parapet: its top up the steps, level along the landing
	const top = ( s ) => Math.min( g0 + 0.8 + ( S0 - BLOCK - s ) * ( RISE / TREAD ), H + 0.55 );
	const cuts = [ S0 - BLOCK ];
	for ( let k = 1; k <= N; k ++ ) cuts.push( S0 - BLOCK - TREAD * k );
	cuts.push( SL, SX );
	const out = [ - n[ 0 ], 0, - n[ 1 ] ], inn = [ n[ 0 ], 0, n[ 1 ] ];
	for ( let i = 0; i + 1 < cuts.length; i ++ ) {

		const s0 = cuts[ i ], s1 = cuts[ i + 1 ], t0 = top( s0 ), t1 = top( s1 ), gA = ground( s0 ) - 0.3, gB = ground( s1 ) - 0.3;
		const tread = s1 >= SE - 1e-3 ? g0 + RISE * ( i + 2 ) : H;
		kit.color = WHITE;
		kit.vdata = [ 3, 1, 0.47, 0 ];
		kit.quadFacing( V( s0, AO, gA ), V( s1, AO, gB ), V( s1, AO, t1 ), V( s0, AO, t0 ), out, [ [ s0, gA - g0 ], [ s1, gB - g0 ], [ s1, t1 - g0 ], [ s0, t0 - g0 ] ] );
		kit.quadFacing( V( s0, AI, tread ), V( s1, AI, tread ), V( s1, AI, t1 ), V( s0, AI, t0 ), inn );
		// the black foot along the lane, a hair proud
		kit.color = FOOT;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		const fA = ground( s0 ) + 0.85, fB = ground( s1 ) + 0.85;
		kit.quadFacing( V( s0, AO - 0.01, gA ), V( s1, AO - 0.01, gB ), V( s1, AO - 0.01, fB ), V( s0, AO - 0.01, fA ), out );
		// the cap
		kit.color = CAP;
		kit.quadFacing( V( s0, AO - 0.04, t0 + 0.06 ), V( s1, AO - 0.04, t1 + 0.06 ), V( s1, AI + 0.04, t1 + 0.06 ), V( s0, AI + 0.04, t0 + 0.06 ), [ 0, 1, 0 ] );
		for ( const [ a, f ] of [ [ AO - 0.04, out ], [ AI + 0.04, inn ] ] ) kit.quadFacing( V( s0, a, t0 - 0.02 ), V( s1, a, t1 - 0.02 ), V( s1, a, t1 + 0.06 ), V( s0, a, t0 + 0.06 ), f );
		const c = at( ( s0 + s1 ) / 2, ( AO + AI ) / 2 ), hi = Math.max( t0, t1 ), lo = Math.min( gA, gB );
		this.colliders.addBox( new Vector3( c[ 0 ], ( hi + lo ) / 2, c[ 1 ] ), new Vector3( Math.abs( s1 - s0 ) / 2, ( hi - lo ) / 2, ( AI - AO ) / 2 ), yaw, { walkable: false, tag: 'stair' } );

	}

	// the parapet's start at the block: squared off, its face down to the block
	{

		const s = S0 - BLOCK, t = top( s );
		kit.color = WHITE;
		kit.vdata = [ 1, 1, 0.47, 0 ];
		kit.quadFacing( V( s, AO, g0 + RISE ), V( s, AI, g0 + RISE ), V( s, AI, t ), V( s, AO, t ), [ u[ 0 ], 0, u[ 1 ] ] );
		for ( let k = 0; k * 0.3 < t - g0 - RISE - 0.05; k ++ ) box( s + 0.01, s - ( k % 2 ? 0.2 : 0.32 ), AO - 0.015, AO + 0.15, g0 + RISE + k * 0.3, Math.min( t, g0 + RISE + k * 0.3 + 0.28 ), QUOIN );

	}

	// its end past the landing: across to the house, whitewashed over the black foot, quoins up its outer corner
	const tE = top( SX );
	box( SX, SL, AO, AH, foot, tE, WHITE, { plaster: true, walk: false } );
	box( SX - 0.005, SL, AO - 0.01, AH, foot, ground( SX ) + 0.85, FOOT );
	for ( let k = 0; ( k + 1 ) * 0.3 < tE - ground( SX ) - 0.85; k ++ ) {

		const y = ground( SX ) + 0.85 + k * 0.3, w = k % 2 ? 0.2 : 0.32;
		box( SX - 0.015, SX + w, AO - 0.015, AO + 0.1, y, y + 0.28, QUOIN );
		box( SX - 0.015, SX + 0.1, AO - 0.015, AO + ( k % 2 ? 0.32 : 0.2 ), y, y + 0.28, QUOIN );

	}

	box( SX - 0.04, SL + 0.02, AO - 0.04, AH, tE, tE + 0.07, CAP );
	// the flowerpot on it, a few leaves
	box( SX + 0.05, SX + 0.3, AO + 0.02, AO + 0.24, tE + 0.07, tE + 0.3, POT );
	box( SX + 0.02, SX + 0.33, AO - 0.01, AO + 0.27, tE + 0.3, tE + 0.42, srgbToLinear( [ 0.2, 0.33, 0.13 ] ) );
	// the door at the landing, in a stone frame on the house's front
	const ds = ( SE + SL ) / 2, DW = 0.82, DH = 2.0, F = 0.13;
	// (the frame's jambs and lintel standing out from the wall, the door set back in it; Town's walls stand a
	// little in front of the footprint)
	box( ds - DW / 2 - F, ds - DW / 2, AH - 0.32, AH - 0.1, H - 0.02, H + DH, QUOIN );
	box( ds + DW / 2, ds + DW / 2 + F, AH - 0.32, AH - 0.1, H - 0.02, H + DH, QUOIN );
	box( ds - DW / 2 - F, ds + DW / 2 + F, AH - 0.32, AH - 0.1, H + DH, H + DH + F, QUOIN );
	box( ds - DW / 2, ds + DW / 2, AH - 0.26, AH - 0.16, H, H + DH, srgbToLinear( [ 0.4, 0.24, 0.17 ] ) );
	for ( let k = 1; k < 4; k ++ ) box( ds - DW / 2 + DW * k / 4 - 0.008, ds - DW / 2 + DW * k / 4 + 0.008, AH - 0.27, AH - 0.26, H, H + DH, srgbToLinear( [ 0.25, 0.15, 0.11 ] ) );

};

// the low wall on the left going up the Travessa de Santa Maria's steps, and the patio it holds up (photos
// references/...-1422-8d8021fc-..., -1434-ebe779fa-...): its top level with the patio, which is level with the
// street where the wall ends a third of the way up (past it the steps' ends open onto the patio), so it grows as
// the street falls; ochre, a white band along its top, capped with grey
// stones. At its far end a square planter, higher, a small tree in it. On the patio, along the wall at its back
// (_smPatioWall), two stone benches, a slab leant on it, a block of stone; the door of the annex under the
// square, in a stone frame, at the far end
Town.prototype._smTravessaWall = function () {

	const T = this.terrain, S = santaMariaTravessa(), M = T.smTravessa, kit = this.walls;
	if ( ! S || ! M ) return;
	const yaw = Math.atan2( - S.u[ 1 ], S.u[ 0 ] ), TH = 1.0; // (thick: over the ground's step up to the patio behind its face)
	const OCHRE = srgbToLinear( [ 0.84, 0.6, 0.2 ] ), WHITE = srgbToLinear( [ 0.9, 0.89, 0.85 ] ), CAP = srgbToLinear( [ 0.62, 0.61, 0.58 ] );
	const STONE = srgbToLinear( [ 0.7, 0.69, 0.65 ] ), DOOR = srgbToLinear( [ 0.3, 0.38, 0.42 ] );
	// a box in the street's frame: d along it, a across (from a0 to a1)
	const box = ( d0, d1, a0, a1, bottom, top, color, walk = null ) => {

		const c = S.at( ( d0 + d1 ) / 2, ( a0 + a1 ) / 2 );
		kit.color = color;
		kit.vdata = [ 0, 0, 0.53, 4 ]; // (flat paint: the plaster's would paint it white over a coloured foot)
		kit.box( c[ 0 ], ( bottom + top ) / 2, c[ 1 ], d1 - d0, top - bottom, a1 - a0, yaw, 'bottom' );
		if ( walk !== null ) this.colliders.addBox( new Vector3( c[ 0 ], ( bottom + top ) / 2, c[ 1 ] ), new Vector3( ( d1 - d0 ) / 2, ( top - bottom ) / 2, ( a1 - a0 ) / 2 ), yaw, { walkable: walk, tag: 'wall' } );

	};
	const P = M.patio + 0.04, bottom = M.foot - 1.2, D0 = - 4.4, D1 = S.patio.dWall; // (to where its top meets the street's)
	// the wall: straight from its end by the steps out to the high corner at the patio's far end (its face along
	// aW), in a frame along it: t from that end, q across toward the patio
	const WA = S.at( D1, S.aW( D1 ) ), WB = S.at( D0, S.aW( D0 ) ), WL = Math.hypot( WB[ 0 ] - WA[ 0 ], WB[ 1 ] - WA[ 1 ] );
	const wt = [ ( WB[ 0 ] - WA[ 0 ] ) / WL, ( WB[ 1 ] - WA[ 1 ] ) / WL ], wq = ( () => {

		// (toward the patio: the side a grows on)
		const q = [ - wt[ 1 ], wt[ 0 ] ], P1 = S.at( 0, 1 ), P0 = S.at( 0, 0 );
		return q[ 0 ] * ( P1[ 0 ] - P0[ 0 ] ) + q[ 1 ] * ( P1[ 1 ] - P0[ 1 ] ) > 0 ? q : [ - q[ 0 ], - q[ 1 ] ];

	} )();
	const yawW = Math.atan2( - wt[ 1 ], wt[ 0 ] );
	const wbox = ( t0, t1, q0, q1, y0, y1, color, walk = null ) => {

		const c = [ WA[ 0 ] + wt[ 0 ] * ( t0 + t1 ) / 2 + wq[ 0 ] * ( q0 + q1 ) / 2, WA[ 1 ] + wt[ 1 ] * ( t0 + t1 ) / 2 + wq[ 1 ] * ( q0 + q1 ) / 2 ];
		kit.color = color;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		kit.box( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ], t1 - t0, y1 - y0, q1 - q0, yawW, 'bottom' );
		if ( walk !== null ) this.colliders.addBox( new Vector3( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ] ), new Vector3( ( t1 - t0 ) / 2, ( y1 - y0 ) / 2, ( q1 - q0 ) / 2 ), yawW, { walkable: walk, tag: 'wall' } );

	};
	wbox( - 0.01, WL, 0, TH, bottom, P - 0.2, OCHRE );
	wbox( - 0.01, WL, 0, 0.36, P - 0.2, P, WHITE );
	// (walkable level with the patio, over the strip of setts behind its cap: the ground's step up is under it)
	{

		const c = [ WA[ 0 ] + wt[ 0 ] * WL / 2 + wq[ 0 ] * 0.675, WA[ 1 ] + wt[ 1 ] * WL / 2 + wq[ 1 ] * 0.675 ];
		this.colliders.addBox( new Vector3( c[ 0 ], ( bottom + P ) / 2, c[ 1 ] ), new Vector3( WL / 2, ( P - bottom ) / 2, 0.675 ), yawW, { walkable: true, tag: 'wall' } );

	}
	// its cap: rough grey stones of uneven length, some proud, set in a line along its top (the photo)
	{

		const r = mulberry32( 1541 );
		let t = - 0.02;
		while ( t < WL - 0.05 ) {

			const len = Math.min( WL + 0.01 - t, 0.28 + r() * 0.3 ), h = 0.05 + r() * 0.06, g = 0.86 + r() * 0.24;
			wbox( t, t + len - 0.015, - 0.04 + r() * 0.03, 0.36 + r() * 0.06, P, P + h, CAP.map( ( v ) => v * g ) );
			t += len;

		}

	}

	// at its far end the high corner (the photo): a raised block against the patio's far wall under its left
	// window, the wall running into its corner; ochre, a white band along its top, its top mossy stone. At its
	// foot, in the corner with the wall, a small bed with a little tree in it
	{

		const d0 = - 6.0, d1 = D0, a0 = 2.7, a1 = 4.95, Y = P + 0.04; // (its top the patio's, the ground falling away before it)
		box( d0, d1, a0, a1, bottom, Y - 0.45, OCHRE, true );
		box( d0, d1, a0, a1, Y - 0.45, Y - 0.03, WHITE );
		box( d0, d1 + 0.02, a0 - 0.02, a1, Y - 0.03, Y, srgbToLinear( [ 0.6, 0.6, 0.52 ] ) );
		// the bed: a low stone kerb round dark earth, against the block's front and the wall's face, on the
		// small court's floor there (TerrainData's pocket)
		const g = M.pocket ? M.pocket.at( ...S.at( D0 + 0.4, S.aW( D0 + 0.4 ) - 0.4 ) ) : M.steps[ 0 ].yf, b0 = D0 + 0.02, b1 = D0 + 0.75, q0 = S.aW( D0 + 0.4 ) - 0.85, q1 = S.aW( D0 + 0.4 ) - 0.02;
		box( b0, b1, q0, q1, g - 0.2, g + 0.12, srgbToLinear( [ 0.6, 0.59, 0.55 ] ), true );
		box( b0 + 0.08, b1 - 0.08, q0 + 0.08, q1 - 0.02, g + 0.12, g + 0.14, srgbToLinear( [ 0.25, 0.2, 0.15 ] ) );
		// the tree: a thin trunk leaning a little out of the corner, a few small clumps of leaves, sparse
		const c = S.at( ( b0 + b1 ) / 2, ( q0 + q1 ) / 2 ), r = mulberry32( 1434 );
		kit.color = srgbToLinear( [ 0.3, 0.24, 0.18 ] );
		kit.vdata = [ 0, 0, 0.53, 4 ];
		for ( let k = 0; k < 6; k ++ ) {

			// (in pieces, each a little further out)
			const lean = 0.05 * k;
			kit.box( c[ 0 ] + S.n[ 0 ] * - lean * 0.6 + S.u[ 0 ] * lean, g + 0.14 + 0.22 * ( k + 0.5 ), c[ 1 ] + S.n[ 1 ] * - lean * 0.6 + S.u[ 1 ] * lean, 0.06 - k * 0.005, 0.24, 0.06 - k * 0.005, yaw );

		}

		const top = [ c[ 0 ] - S.n[ 0 ] * 0.18 + S.u[ 0 ] * 0.3, g + 1.45, c[ 1 ] - S.n[ 1 ] * 0.18 + S.u[ 1 ] * 0.3 ];
		for ( let i = 0; i < 22; i ++ ) {

			const ox = ( r() - 0.5 ) * 1.0, oz = ( r() - 0.5 ) * 1.0, oy = ( r() - 0.4 ) * 0.9, sz = 0.1 + r() * 0.12;
			kit.color = srgbToLinear( r() < 0.5 ? [ 0.2, 0.33, 0.13 ] : [ 0.27, 0.4, 0.17 ] );
			kit.box( top[ 0 ] + ox, top[ 1 ] + oy, top[ 2 ] + oz, sz, sz * 0.7, sz, r() * 3 );

		}

	}

	// on the patio, along the wall at its back (its face at a = 6.6)
	const AB = 6.6;
	box( - 4.2 - 0.62, - 4.2 + 0.62, AB - 0.06, AB - 0.01, P - 0.02, P + 2.25, STONE );
	box( - 4.2 - 0.47, - 4.2 + 0.47, AB - 0.12, AB - 0.04, P, P + 2.1, DOOR );
	for ( const [ d0, d1 ] of [ [ - 2.4, - 0.6 ], [ 0.6, 2.4 ] ] ) {

		// a bench: a slab on two blocks
		box( d0, d1, AB - 0.5, AB - 0.08, P + 0.38, P + 0.46, STONE, true );
		for ( const e of [ d0 + 0.15, d1 - 0.35 ] ) box( e, e + 0.2, AB - 0.45, AB - 0.13, P - 0.02, P + 0.38, STONE );

	}

	// the slab leant on the wall, and the block of stone at its corner by the alley
	{

		const c = S.at( 2.8, AB - 0.25 );
		kit.color = STONE;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		kit.box( c[ 0 ], P + 0.4, c[ 1 ], 0.8, 0.85, 0.06, yaw, '' );
		box( 3.6, 4.5, AB - 0.95, AB - 0.05, P - 0.02, P + 0.8, srgbToLinear( [ 0.62, 0.6, 0.55 ] ), false );

	}

	// the alley's left side (photo references/...-2132-716c22e4-...): from the ochre wall's end to the house's corner
	// a thick low parapet, whitewashed and rounded over, its top climbing with the steps (on from there the wall
	// round the patio is that side); on the patio's side it
	// stands as a wall down to the patio. A stone trough against it there
	const Al = S.alley, B = M.alley;
	if ( Al && B ) {

		const AP = ( sv, q ) => S.at( Al.base[ 0 ] + Al.w[ 0 ] * sv + Al.l[ 0 ] * q, Al.base[ 1 ] + Al.w[ 1 ] * sv + Al.l[ 1 ] * q );
		const p0 = AP( 0, 0 ), p1 = AP( 1, 0 ), wv = [ p1[ 0 ] - p0[ 0 ], p1[ 1 ] - p0[ 1 ] ], q1 = AP( 0, 1 ), lv = [ q1[ 0 ] - p0[ 0 ], q1[ 1 ] - p0[ 1 ] ];
		const yawA = Math.atan2( - wv[ 1 ], wv[ 0 ] );
		// (from where the alley's left edge crosses the ochre wall's line to the patio wall's corner)
		const Q0 = Al.W / 2, Q1 = Q0 + 0.42, S0 = 0.8, S1 = 5.7, N = 12;
		const V = ( sv, q, y ) => { const p = AP( sv, q ); return [ p[ 0 ], y, p[ 1 ] ]; };
		// (its top a smooth slope along the line of the nosings)
		const nose = ( sv ) => { const st = B.steps.find( ( q ) => sv < q.s1 ) || B.steps.at( - 1 ); return st.y - B.rise + B.rise * ( sv - st.s0 ) / ( st.s1 - st.s0 ); };
		const topAt = ( sv ) => Math.max( P + 0.75, nose( sv ) + 0.72 );
		kit.color = WHITE;
		for ( let i = 0; i < N; i ++ ) {

			const s0 = S0 + ( S1 - S0 ) * i / N, s1 = S0 + ( S1 - S0 ) * ( i + 1 ) / N, t0 = topAt( s0 ), t1 = topAt( s1 );
			kit.vdata = [ s1 - s0, 1, 0.61, 0 ];
			// (the alley's face, from below its treads; the patio's, from the patio; the top, its edges rounded)
			kit.quadFacing( V( s0, Q0, bottom ), V( s1, Q0, bottom ), V( s1, Q0, t1 - 0.08 ), V( s0, Q0, t0 - 0.08 ), [ - lv[ 0 ], 0, - lv[ 1 ] ], [ [ s0, 0 ], [ s1, 0 ], [ s1, t1 - P ], [ s0, t0 - P ] ] );
			kit.quadFacing( V( s0, Q1, P - 0.05 ), V( s1, Q1, P - 0.05 ), V( s1, Q1, t1 - 0.08 ), V( s0, Q1, t0 - 0.08 ), [ lv[ 0 ], 0, lv[ 1 ] ], [ [ s0, 0 ], [ s1, 0 ], [ s1, t1 - P ], [ s0, t0 - P ] ] );
			for ( const [ qa, qb, ya, yb ] of [ [ Q0, Q0 + 0.08, - 0.08, 0 ], [ Q0 + 0.08, Q1 - 0.08, 0, 0 ], [ Q1 - 0.08, Q1, 0, - 0.08 ] ] )
				kit.quadFacing( V( s0, qa, t0 + ya ), V( s1, qa, t1 + ya ), V( s1, qb, t1 + yb ), V( s0, qb, t0 + yb ), [ 0, 1, 0 ] );
			const c = AP( ( s0 + s1 ) / 2, ( Q0 + Q1 ) / 2 ), hi = Math.max( t0, t1 );
			this.colliders.addBox( new Vector3( c[ 0 ], ( bottom + hi ) / 2, c[ 1 ] ), new Vector3( ( s1 - s0 ) / 2, ( hi - bottom ) / 2, ( Q1 - Q0 ) / 2 ), yawA, { walkable: false, tag: 'wall' } );

		}

		// its low end, rounded off at the ochre wall
		{

			const t = topAt( S0 );
			kit.vdata = [ 0.4, 1, 0.61, 0 ];
			kit.quadFacing( V( S0, Q0, bottom ), V( S0, Q1, bottom ), V( S0, Q1, t - 0.08 ), V( S0, Q0, t - 0.08 ), [ - wv[ 0 ], 0, - wv[ 1 ] ] );

		}

		// the trough on the patio's side: a long basin of grey stone against the parapet, water dark in it
		{

			const s0 = 1.4, s1 = 3.0, qa = Q1 + 0.02, qb = Q1 + 0.62, Y = P + 0.55, c = AP( ( s0 + s1 ) / 2, ( qa + qb ) / 2 );
			const tb = ( q0, q1, y0, y1, color ) => {

				const cc = AP( ( s0 + s1 ) / 2, ( q0 + q1 ) / 2 );
				kit.color = color;
				kit.vdata = [ 0, 0, 0.53, 4 ];
				kit.box( cc[ 0 ], ( y0 + y1 ) / 2, cc[ 1 ], s1 - s0, y1 - y0, q1 - q0, yawA, 'bottom' );

			};
			tb( qa, qb, P - 0.05, Y, srgbToLinear( [ 0.58, 0.57, 0.53 ] ) );
			tb( qa + 0.08, qb - 0.08, Y - 0.12, Y + 0.005, srgbToLinear( [ 0.08, 0.09, 0.08 ] ) );
			this.colliders.addBox( new Vector3( c[ 0 ], ( P + Y ) / 2, c[ 1 ] ), new Vector3( ( s1 - s0 ) / 2, ( Y - P ) / 2, ( qb - qa ) / 2 ), yawA, { walkable: true, tag: 'wall' } );

		}

	}

};

// the wall round the patio beside the Travessa de Santa Maria's steps (photos references/...-1434-ebe779fa-...,
// -2132-716c22e4-...): no house, a retaining wall like the one round Praça de Santa Maria's terrace, holding the
// square's ground up behind it (TerrainData fills it to the square's level) and standing about a metre over it;
// whitewashed, 0.6 m thick, its top flat, an ochre foot on the patio's side. Across the patio's far end, along
// its back, and on up the alley's left side past the parapet. In it, the annex under the square: its door at the
// patio's far end (_smTravessaWall), two windows in stone frames across the far end
Town.prototype._smPatioWall = function () {

	const T = this.terrain, S = santaMariaTravessa(), M = T.smTravessa, kit = this.walls;
	if ( ! S || ! M || ! S.wall || M.square === undefined ) return;
	const P = M.patio + 0.04, Y = M.square + 1.0, B0 = M.patio - 0.6, TH = S.wallTh;
	const OCHRE = srgbToLinear( [ 0.84, 0.6, 0.2 ] ), WHITE = srgbToLinear( [ 0.92, 0.91, 0.88 ] );
	const V = ( q, y ) => { const p = S.at( q[ 0 ], q[ 1 ] ); return [ p[ 0 ], y, p[ 1 ] ]; };
	const W = S.wall;
	let u0 = 0;
	for ( let i = 0; i + 1 < W.length; i ++ ) {

		const A = W[ i ], B = W[ i + 1 ], L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] ), t = [ ( B[ 0 ] - A[ 0 ] ) / L, ( B[ 1 ] - A[ 1 ] ) / L ];
		// (its face toward the patio or the alley: right of the way along it; its back TH behind, toward the square)
		const f = [ t[ 1 ], - t[ 0 ] ], Ab = S.wallBack[ i ], Bb = S.wallBack[ i + 1 ]; // (mitred where it turns)
		const wf = ( q ) => { const p0 = S.at( 0, 0 ), p = S.at( q[ 0 ], q[ 1 ] ); return [ p[ 0 ] - p0[ 0 ], 0, p[ 1 ] - p0[ 1 ] ]; };
		const face = wf( f ), u1 = u0 + L, alley = i === W.length - 2;
		// (up the alley only as high as the square's ground behind it, its top flush with it, from where it leaves
		// the patio's tall wall: as marked on a screenshot)
		const YA = alley ? M.square + 0.02 : Y, YB = YA;
		// (the plaster's foot band in the kit's colour: ochre on the patio's side, none up the alley's)
		kit.color = alley ? WHITE : OCHRE;
		kit.vdata = [ L, 1, 0.71 + i * 0.1, 0 ];
		kit.quadFacing( V( A, B0 ), V( B, B0 ), V( B, YB ), V( A, YA ), face, [ [ u0, B0 - P ], [ u1, B0 - P ], [ u1, YB - P ], [ u0, YA - P ] ] );
		kit.color = WHITE;
		kit.quadFacing( V( Ab, B0 ), V( Bb, B0 ), V( Bb, YB ), V( Ab, YA ), [ - face[ 0 ], 0, - face[ 2 ] ], [ [ u0, 3 ], [ u1, 3 ], [ u1, 3 + YB - B0 ], [ u0, 3 + YA - B0 ] ] );
		kit.quadFacing( V( A, YA ), V( B, YB ), V( Bb, YB ), V( Ab, YA ), [ 0, 1, 0 ], [ [ u0, 8 ], [ u1, 8 ], [ u1, 8.6 ], [ u0, 8.6 ] ] );
		const c = S.at( ( A[ 0 ] + B[ 0 ] + Ab[ 0 ] + Bb[ 0 ] ) / 4, ( A[ 1 ] + B[ 1 ] + Ab[ 1 ] + Bb[ 1 ] ) / 4 ), dir = wf( t );
		this.colliders.addBox( new Vector3( c[ 0 ], ( B0 + YA ) / 2, c[ 1 ] ), new Vector3( L / 2, ( YA - B0 ) / 2, TH / 2 ), Math.atan2( - dir[ 2 ], dir[ 0 ] ), { walkable: alley, tag: 'wall' } );
		// (the tall wall's end over the low one where they meet, across the mitre)
		if ( i + 2 === W.length - 1 && YA > M.square + 0.02 ) {

			kit.color = WHITE;
			kit.vdata = [ TH, 1, 0.75, 0 ];
			const yl = M.square + 0.02;
			kit.quadFacing( V( B, yl ), V( Bb, yl ), V( Bb, YA ), V( B, YA ), dir, [ [ 0, yl - P + 5 ], [ TH, yl - P + 5 ], [ TH, YA - P + 5 ], [ 0, YA - P + 5 ] ] );

		}
		// its open ends: at the far end against the planter, and at the alley's top
		for ( const [ E, Eb, first ] of [ [ A, Ab, i === 0 ], [ B, Bb, i === W.length - 2 ] ] ) {

			if ( ! first ) continue;
			kit.color = WHITE;
			kit.vdata = [ TH, 1, 0.73, 0 ];
			const out = E === A ? [ - dir[ 0 ], 0, - dir[ 2 ] ] : dir;
			const yE = E === A ? YA : YB;
			kit.quadFacing( V( E, B0 ), V( Eb, B0 ), V( Eb, yE ), V( E, yE ), out, [ [ 0, B0 - P + 5 ], [ TH, B0 - P + 5 ], [ TH, yE - P + 5 ], [ 0, yE - P + 5 ] ] );

		}

		u0 = u1;

	}

	// the annex's two windows across the far end: grey stone frames, small panes
	const STONE = srgbToLinear( [ 0.72, 0.7, 0.65 ] ), GLASS = srgbToLinear( [ 0.08, 0.09, 0.1 ] ), BAR = srgbToLinear( [ 0.88, 0.88, 0.86 ] );
	const yawF = ( () => { const p0 = S.at( 0, 0 ), p1 = S.at( 0, 1 ); return Math.atan2( - ( p1[ 1 ] - p0[ 1 ] ), p1[ 0 ] - p0[ 0 ] ); } )();
	const pane = ( a0, a1, y0, y1, proud, color ) => {

		const c = S.at( W[ 0 ][ 0 ] + proud / 2, ( a0 + a1 ) / 2 );
		kit.color = color;
		kit.vdata = [ 0, 0, 0.53, 4 ];
		kit.box( c[ 0 ], ( y0 + y1 ) / 2, c[ 1 ], a1 - a0, y1 - y0, proud, yawF );

	};
	for ( const a of [ 3.3, 5.0 ] ) {

		const y0 = P + 1.7, w = 0.85, h = 1.05;
		pane( a - w / 2 - 0.2, a + w / 2 + 0.2, y0 - 0.2, y0 + h + 0.2, 0.07, STONE );
		pane( a - w / 2, a + w / 2, y0, y0 + h, 0.09, GLASS );
		for ( let k = 1; k < 3; k ++ ) pane( a - w / 2 + w * k / 3 - 0.015, a - w / 2 + w * k / 3 + 0.015, y0, y0 + h, 0.1, BAR );
		for ( let k = 1; k < 3; k ++ ) pane( a - w / 2, a + w / 2, y0 + h * k / 3 - 0.015, y0 + h * k / 3 + 0.015, 0.1, BAR );

	}

};

// the part of polygon pts on one side (sign -1: n·p <= c, +1: n·p >= c) of the line n·p = c (Sutherland-Hodgman)
function clipHalf( pts, n, c, sign ) {

	const out = [], f = ( q ) => sign * ( q[ 0 ] * n[ 0 ] + q[ 1 ] * n[ 1 ] - c );
	for ( let i = 0; i < pts.length; i ++ ) {

		const a = pts[ i ], b = pts[ ( i + 1 ) % pts.length ], fa = f( a ), fb = f( b );
		if ( fa >= 0 ) out.push( a );
		if ( ( fa >= 0 ) !== ( fb >= 0 ) ) {

			const t = fa / ( fa - fb );
			out.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ] );

		}

	}

	if ( out.length ) out.push( out[ 0 ] );
	return out;

}

Town.prototype._crossesStreet = function ( a, b ) {

	const k = Math.floor( ( a[ 0 ] + b[ 0 ] ) / 40 ) * 73856093 ^ Math.floor( ( a[ 1 ] + b[ 1 ] ) / 40 ) * 19349663;
	for ( const [ p, q ] of this.streetSegs.get( k ) || [] ) {

		const d = ( b[ 0 ] - a[ 0 ] ) * ( q[ 1 ] - p[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( q[ 0 ] - p[ 0 ] );
		if ( Math.abs( d ) < 1e-9 ) continue;
		const t = ( ( p[ 0 ] - a[ 0 ] ) * ( q[ 1 ] - p[ 1 ] ) - ( p[ 1 ] - a[ 1 ] ) * ( q[ 0 ] - p[ 0 ] ) ) / d;
		const u = ( ( p[ 0 ] - a[ 0 ] ) * ( b[ 1 ] - a[ 1 ] ) - ( p[ 1 ] - a[ 1 ] ) * ( b[ 0 ] - a[ 0 ] ) ) / d;
		if ( t >= 0 && t <= 1 && u >= 0 && u <= 1 ) return true;

	}

	return false;

};

// drop the closing duplicate and near-duplicate vertices
function cleanPolygon( pts ) {

	const out = [];
	for ( const p of pts ) {

		const q = out[ out.length - 1 ];
		if ( ! q || Math.hypot( p[ 0 ] - q[ 0 ], p[ 1 ] - q[ 1 ] ) > 0.15 ) out.push( [ p[ 0 ], p[ 1 ] ] );

	}

	while ( out.length > 2 ) {

		const a = out[ 0 ], b = out[ out.length - 1 ];
		if ( Math.hypot( a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ] ) <= 0.15 ) out.pop();
		else break;

	}

	return out;

}

// insert vertices where f() changes sign along the edges
function splitAt( poly, f ) {

	const out = [];
	for ( let i = 0; i < poly.length; i ++ ) {

		const a = poly[ i ], b = poly[ ( i + 1 ) % poly.length ];
		out.push( a );
		const fa = f( a ), fb = f( b );
		if ( ( fa < 0 && fb > 0 ) || ( fa > 0 && fb < 0 ) ) {

			const t = fa / ( fa - fb );
			out.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ] );

		}

	}

	return out;

}

// Sutherland-Hodgman against lo <= f(q) <= hi (f linear)
function clipBand( poly, f, lo, hi ) {

	const clip = ( P, g ) => {

		const out = [];
		for ( let i = 0; i < P.length; i ++ ) {

			const a = P[ i ], b = P[ ( i + 1 ) % P.length ];
			const ga = g( a ), gb = g( b );
			if ( ga >= 0 ) out.push( a );
			if ( ( ga >= 0 ) !== ( gb >= 0 ) ) {

				const t = ga / ( ga - gb );
				out.push( [ a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t ] );

			}

		}

		return out;

	};

	let P = poly;
	if ( lo > - Infinity ) P = clip( P, ( q ) => f( q ) - lo );
	if ( hi < Infinity ) P = clip( P, ( q ) => hi - f( q ) );
	return cleanPolygon( P );

}

// ear clipping for a simple polygon (any winding); returns index triples
export function earcut( poly ) {

	const n = poly.length;
	if ( n < 3 ) return [];
	const area = polygonArea( poly );
	const ccw = area > 0;
	const idx = [];
	for ( let i = 0; i < n; i ++ ) idx.push( i );
	const tris = [];
	const cross = ( a, b, c ) => ( b[ 0 ] - a[ 0 ] ) * ( c[ 1 ] - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( c[ 0 ] - a[ 0 ] );
	const inside = ( p, a, b, c ) => {

		const d1 = cross( a, b, p ), d2 = cross( b, c, p ), d3 = cross( c, a, p );
		return ccw ? ( d1 >= 0 && d2 >= 0 && d3 >= 0 ) : ( d1 <= 0 && d2 <= 0 && d3 <= 0 );

	};

	let guard = 0;
	while ( idx.length > 3 && guard ++ < 4 * n * n ) {

		let found = false;
		for ( let k = 0; k < idx.length; k ++ ) {

			const i0 = idx[ ( k - 1 + idx.length ) % idx.length ], i1 = idx[ k ], i2 = idx[ ( k + 1 ) % idx.length ];
			const a = poly[ i0 ], b = poly[ i1 ], c = poly[ i2 ];
			const cr = cross( a, b, c );
			if ( ccw ? cr <= 1e-9 : cr >= - 1e-9 ) continue; // reflex or degenerate
			let ok = true;
			for ( const j of idx ) {

				if ( j === i0 || j === i1 || j === i2 ) continue;
				if ( inside( poly[ j ], a, b, c ) ) {

					ok = false;
					break;

				}

			}

			if ( ! ok ) continue;
			tris.push( [ i0, i1, i2 ] );
			idx.splice( k, 1 );
			found = true;
			break;

		}

		if ( ! found ) {

			// degenerate leftovers: fan the rest
			for ( let k = 1; k + 1 < idx.length; k ++ ) tris.push( [ idx[ 0 ], idx[ k ], idx[ k + 1 ] ] );
			return tris;

		}

	}

	if ( idx.length === 3 ) tris.push( [ idx[ 0 ], idx[ 1 ], idx[ 2 ] ] );
	return tris;

}

function triNormal( a, b, c ) {

	const ux = b[ 0 ] - a[ 0 ], uy = b[ 1 ] - a[ 1 ], uz = b[ 2 ] - a[ 2 ];
	const vx = c[ 0 ] - a[ 0 ], vy = c[ 1 ] - a[ 1 ], vz = c[ 2 ] - a[ 2 ];
	const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
	const l = Math.hypot( nx, ny, nz ) || 1;
	return [ nx / l, ny / l, nz / l ];

}
