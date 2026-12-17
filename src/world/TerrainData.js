import { Noise2D, smoothstep, clamp, lerp } from '../util/Noise.js';
import { WORLD } from './WorldLayout.js';
import { OSM, sampleGrid, sampleGridLinear, curtainWall, resample, SegmentIndex, pointInPolygon, segmentDistance } from './obidos/Geo.js';

const RES = 2048; // 1 m texels over the 2048 m domain

// street half-widths (m) by OSM highway class
const STREET_HALF = {
	motorway: 6, motorway_link: 3.5, primary: 4, primary_link: 3, secondary: 3.5, tertiary: 3.2, unclassified: 2.8,
	residential: 2.6, service: 2.0, pedestrian: 2.0, living_street: 2.2, footway: 0.9, path: 0.6, cycleway: 1.0,
	track: 1.5, steps: 1.0,
};
const UNPAVED = new Set( [ 'earth', 'dirt', 'ground', 'grass', 'unpaved', 'compacted', 'gravel', 'sand', 'rock' ] );

// Óbidos heightmap (1 m texels over 2048 m) plus bilinear queries.
//
// Heights are the DGT LiDAR terrain model (bare ground, 2 m, from tools/geodata) where it covers the
// town, and elsewhere the Copernicus surface model (10 m grid, bicubic) with small relief added on open
// ground; tools/geodata feathers one into the other. The ground is shaped along the curtain wall: the ground at its outer foot is pulled down
// so the wall stands ~8-12 m above it, as at Óbidos, while inside it is only a few metres above the
// streets. Outside the domain heightAt() falls back to the far DEM grid.
//
// Masks (Uint8 0..255 per texel; TerrainBake packs them into the splat map):
//   sand  -> farmland: open, flat cultivated ground (the shader lays the field patchwork on it)
//   path  -> streets and roads (255 paved: setts, paving stones, asphalt; ~130 unpaved tracks)
//   gully -> scrub and woodland (OSM scrub / wood, steep uncultivated slopes)
//   scarp -> town ground (inside the walls and among the houses outside them)
//   rock  -> bare limestone (Float32 0..1) on the steepest slopes
// the square outside Porta da Vila, between the gate and the houses south of it
// the inside of Porta da Vila's tower, and the passages through its two arches: a level floor of setts
export const PORTA_DA_VILA_TOWER = [ [ - 60.9, 224.9 ], [ - 52.9, 225.4 ], [ - 52.9, 223 ], [ - 49.3, 223 ], [ - 49.3, 226.2 ], [ - 48.4, 226.2 ], [ - 48.6, 234.8 ], [ - 56.7, 234.8 ], [ - 56.7, 236.6 ], [ - 60.3, 236.6 ], [ - 60.3, 234.8 ], [ - 60.9, 234.8 ], [ - 60.9, 224.9 ] ];
// the retaining wall between Rua Porta da Vila and Rua do Cemitério, above it on the right going south
export const CEMITERIO_WALL = [ [ - 57, 249 ], [ - 56.7, 268.2 ], [ - 59.5, 277.9 ], [ - 60.7, 286.7 ], [ - 60.9, 291.8 ], [ - 62.6, 307.1 ], [ - 67.6, 328.9 ], [ - 69.6, 334.9 ], [ - 75.4, 348.4 ], [ - 80.4, 360 ], [ - 83.4, 366.9 ] ];
// the small square just inside Porta da Vila, between Rua Direita (west) and the lane going down to the
// right (east), in front of the house where they part: its corners, the house's side first
export const PV_PRACETA = [ [ - 55, 196.2 ], [ - 47.6, 195.7 ], [ - 49.5, 213.8 ], [ - 51.4, 213.8 ], [ - 53.1, 210 ], [ - 55, 196.2 ] ];
// from the inner arch to the small square's front, where Rua Direita and the lane part, across to the
// house on the right
export const PV_FORK = [ [ - 53.6, 223.2 ], [ - 47.8, 223.6 ], [ - 43.4, 215.4 ], [ - 45, 213.4 ], [ - 52.6, 213.4 ], [ - 53.6, 223.2 ] ];
// the lane on the right of the small square, from its wall to the houses' fronts, down to the crossing
export const PV_LANE = [ [ - 49.3, 213.6 ], [ - 43.2, 215.3 ], [ - 43.5, 211.2 ], [ - 42.5, 208.7 ], [ - 41, 197.9 ], [ - 40.4, 191 ], [ - 47.3, 191 ], [ - 47.2, 195.8 ], [ - 49.3, 213.6 ] ];
// the narrow way on from the lane by Porta da Vila's flight (the video references/IMG_4350): along the
// curtain south-west between it and a garden wall, then right between two gardens' walls; its middle
// across the lane by Porta da Vila's flight past its corner, and along the curtain: the ground's rise at a
// signed distance from the middle (positive toward the strip of steps): low by the flight's wall or the
// curtain, climbing 12 cm a metre to 60 cm short of the middle, level from there across the strip, so it lies
// on the ground
const CROSS = ( sd ) => 0.12 * Math.max( - 2.0, Math.min( 0, sd + 0.6 ) );
const clamp01 = ( v ) => Math.min( 1, Math.max( 0, v ) );
export const PV_ALLEY = [ [ - 73.8, 231.4 ], [ - 77.0, 235.3 ], [ - 83.1, 240.4 ], [ - 94.6, 235.7 ], [ - 101.5, 231.4 ] ];
export const PORTA_DA_VILA_SQUARE = [ [ - 60.2, 236.4 ], [ - 44, 236.4 ], [ - 44, 252 ], [ - 50, 262 ], [ - 60.2, 262 ], [ - 60.2, 236.4 ] ];
// Rua Dom João de Ornelas, going down from the square outside the gate toward the walls' east side
// (OSM's line, from the square), cobbled: a few steps down off the square, then a slope, with a wall
// holding the square up on its left
export const ORNELAS = [ [ - 46.7, 261.2 ], [ - 42.7, 253 ], [ - 39.1, 245.5 ], [ - 35.7, 234.9 ], [ - 31.4, 221.8 ] ];
// The same street further on, along the curtain's foot below Porta Este's corner (photo references/...-img-4391):
// the setts stop at a line of pale stones (guide, going up); between it and the wall a strip of worn ground
// with patches of setts (strip); then a whitewashed wall across the strip and on up the street's edge
// (wall: from the curtain's foot to the corner, then up the street), holding up a garden against the curtain
// (garden: the ground raised inside it, far enough in for the wall to hide the slope).
// the small stones marked S R along that street: one at the white wall's corner, one further down
export const ORNELAS_MARKERS = [ [ 67.1, 111.9 ], [ 59.05, 118.66 ] ];
export const ORNELAS_EAST = {
	street: [ [ 72.8, 110 ], [ 68.1, 114.4 ], [ 60.1, 120.3 ], [ 54.7, 124.2 ], [ 48.3, 127.8 ], [ 41.8, 131.3 ] ],
	guide: [ [ 70.4, 109.9 ], [ 66.9, 113.1 ], [ 60.6, 117.8 ] ],
	strip: [ [ 70.4, 109.9 ], [ 66.9, 113.1 ], [ 59.1, 118.9 ], [ 55.9, 114.4 ], [ 60.5, 112.3 ], [ 66.1, 110.1 ], [ 67.7, 109.3 ] ],
	// (it stops short of the curtain: the steps up into the garden go through the gap, photo references/...-img-4389)
	wall: [ [ 57.56, 116.8 ], [ 58.99, 118.75 ], [ 59.03, 118.88 ], [ 58.95, 119.01 ], [ 53.7, 122.8 ], [ 50.7, 124.5 ] ],
	garden: [ [ 55.63, 116.2 ], [ 57.42, 118.64 ], [ 53, 121.83 ], [ 50.12, 123.45 ], [ 46, 122.5 ], [ 44.5, 119.5 ], [ 50, 114.5 ], [ 55.6, 112.5 ] ],
	// and up the street from it (photo references/...-img-4386): the same wall goes on along the street (OSM's
	// garden wall) to a few steps by the curtain, its top following the street; the garden behind it raised
	// (upperGarden: far enough in for the wall to hide the slope)
	upperWall: [ [ 50.7, 124.5 ], [ 46.99, 126.58 ], [ 43.28, 128.66 ], [ 39.56, 130.74 ], [ 35.85, 132.81 ], [ 32.14, 134.89 ], [ 28.43, 136.97 ], [ 24.71, 139.05 ],
		// (its corner rounded, as in references/...-img-4388)
		[ 21.34, 140.94 ], [ 21.24, 140.99 ], [ 21.12, 141.01 ], [ 21.01, 141.01 ], [ 20.89, 141.00 ], [ 20.79, 140.96 ], [ 20.69, 140.90 ], [ 19.96, 140.35 ] ],
	// along the curtain's face up the street from the stone steps (photo references/...-img-4384): its foot's
	// greyer lowest courses (Walls._footTone) and before them a strip of rough stones in sand
	curtainFoot: [ [ 17.79, 140.99 ], [ 11.1, 149.2 ], [ - 1.64, 168.35 ], [ - 24.9, 203.3 ], [ - 30.31, 211.41 ], [ - 35.5, 219.15 ] ],
	// near the top (photo references/...-img-4383): a whitewashed wall over a yellow foot leaves the curtain, tall
	// there, comes out toward the street and round, its top curving down, into the line of the tall house's
	// front, to its corner (topWall); the street paved wall to wall (topStreet, OSM's centre line)
	topWall: [ [ - 35.65, 219.39 ], [ - 34.75, 220.6 ], [ - 34.2, 222.1 ], [ - 34.55, 223.0 ], [ - 35.3, 225.4 ] ],
	topStreet: [ [ - 20.5, 204.3 ], [ - 24.6, 210.9 ], [ - 31.4, 221.8 ], [ - 35.7, 234.9 ] ],
	upperGarden: [ [ 50.1, 123.46 ], [ 21.6, 139.42 ], [ 19.8, 138.33 ], [ 29.5, 125.2 ], [ 35.5, 122.3 ], [ 46.8, 117.9 ], [ 50.5, 119 ] ],
	// the other way, down the curtain to the fork (photo references/...-img-4390): setts from the curtain's foot
	// to the fronts (pave, foot along the curtain), one even climb (climb); at the fork the lower street goes off
	// to the right (low) under a whitewashed wall with a rounded end (forkWall), holding up the upper street
	// (forkUpper: far enough in for the wall to hide the slope)
	pave: [ [ 67.7, 109.3 ], [ 70.4, 109.9 ], [ 75.7, 109.4 ], [ 77.2, 102.7 ], [ 79.6, 97.5 ], [ 81, 92 ], [ 80, 86.8 ], [ 85.5, 83.2 ], [ 83.4, 81.4 ], [ 81.8, 68.8 ], [ 82.6, 60 ], [ 73, 60 ], [ 71, 80 ], [ 69.5, 92 ] ],
	foot: [ [ 67.8, 109 ], [ 70, 89.7 ], [ 71.4, 76 ], [ 73.3, 60 ] ],
	climb: [ [ 73.2, 109 ], [ 75, 100 ], [ 75.5, 91 ] ],
	low: [ [ 78, 93.6 ], [ 82.2, 89.7 ], [ 86, 86.2 ], [ 90.5, 83.3 ] ],
	forkWall: [ [ 85.9, 83.3 ], [ 80.6, 87.3 ], [ 80.38, 87.36 ], [ 80.18, 87.24 ], [ 80.12, 87.02 ], [ 80.24, 86.82 ] ],
	forkUpper: [ [ 85.2, 82.3 ], [ 79.9, 86.3 ], [ 78, 85 ], [ 79, 80 ], [ 83, 80 ] ],
};
// Porta Este, the gate in the east curtain where Travessa do Poço comes out (photo
// references/...-deforaportaeste), and the lane's end at Rua Padre Nunes Tavares
export const PORTA_ESTE = [ 74.9, 48.5 ];
export const TRAVESSA_POCO_END = [ 47.5, 42.1 ];
// Rua da Porta da Senhora da Graça: from Porta Este north along the curtain's foot (z from .. to)
export const SENHORA_DA_GRACA = { street: 256341205, from: 48, to: 20 };
// the streets outside Porta do Vale, the north-east gate: its approach, Rua da Porta da Senhora da Graça and
// the lane off it either side of the tower, and Rua Porta do Vale going down from there (photo
// references/...-img-4397)
// the flight of steps outside Porta do Vale (photo references/...-img-4408): from the street before the
// way out up to the lane past the block's north-west corner, along its north face: its foot o on the face,
// rising along n (away from the way out), each tread out from the face along t, `width` wide; N steps over
// `run`. Past their outer ends the steps' fronts run on and bend round in half ellipses (`stretch` times as
// long out from the face) to meet in pairs, the first with the last, the second with the one before, and
// so on; between two of those curves the ground ramps round from one step's level to its partner's, and
// round the outermost it ramps from the street's to the lane's for `apron`.
// the Travessa Arco da Cadeia up from the arch (photo references/...-1336-75eb9309-...): its steps' frame. o on
// the arch's face (where Town builds it: the passage's street moved 0.4 m across, its body 0.3 m past the
// street's end), u up the lane, n across it toward the outside stair; the steps from a0 to a1 across, d_end up;
// the passage back to its east face at dEast, half wide either side of a = 0
export function cadeiaLane() {

	const st = OSM.streets.find( ( q ) => q.id === 1177937022 );
	if ( ! st ) return null;
	const [ A, B ] = st.pts, L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
	const u = [ ( B[ 0 ] - A[ 0 ] ) / L, ( B[ 1 ] - A[ 1 ] ) / L ], n = [ u[ 1 ], - u[ 0 ] ], SHIFT = - 0.4, d0 = L / 2 + 0.3;
	const o = [ ( A[ 0 ] + B[ 0 ] ) / 2 + n[ 0 ] * SHIFT + u[ 0 ] * d0, ( A[ 1 ] + B[ 1 ] ) / 2 + n[ 1 ] * SHIFT + u[ 1 ] * d0 ];
	return { o, u, n, a0: - 2.9, a1: 3.4, mid: 0.25, dEnd: 11.9, dEast: - ( L + 0.6 ), half: 1.75, at: ( d, a ) => [ o[ 0 ] + u[ 0 ] * d + n[ 0 ] * a, o[ 1 ] + u[ 1 ] * d + n[ 1 ] * a ] };

}
// the Travessa de Santa Maria up from the top of the Travessa Arco da Cadeia (photo references/...-1422-8d8021fc-...):
// its first stretch, toward Praça de Santa Maria. A at its foot, u up it, n across it to the left (the square's
// side, higher, held up by a low wall at aW( d )); the steps' kerbs askew, their right ends further up: a step's
// line is d + skew * a = const (dp). at( d, a ) the point; atP( dp, a ) the point on step line dp. Beside it on the
// left the wall holds up a level cobbled patio (photo references/...-1434-ebe779fa-...), from d0 to d1 along the
// street and back to a1, where the wall holding up the square's ground stands (Town builds it). From the patio's top end an alley of
// steps climbs to the square along the church's south wall (photo references/...-2132-716c22e4-...): from base
// (in d, a) up w, W wide, len long, its left side q > 0 (the patio's side, a low parapet, then the house)
// the ground round the patio beside the Travessa de Santa Maria as solid plates, not the terrain's 1 m grid
// (which can't make a sharp edge: where it was levelled it left gaps at the floors laid over it). Walls lays
// them; the terrain is brought down under them. In (d, a):
//  - the patio: between lo( d ) (the street wall's capping, or past its end the steps' ends) and hi( d ) (its
//    back wall, or near the alley the parapet's side), from d0 to d1
//  - the square behind its wall and the alley's top: a polygon at the square's level; its edges against the
//    walls and the alley's top step closed, the others open, where the ground comes up to meet it
function smPlates( S ) {

	const Al = S.alley, B = S.wallBack, OUT = 3.0, TOP = Al.len;
	const AP = ( sv, q ) => [ Al.base[ 0 ] + Al.w[ 0 ] * sv + Al.l[ 0 ] * q, Al.base[ 1 ] + Al.w[ 1 ] * sv + Al.l[ 1 ] * q ];
	// the parapet's side toward the patio: q = W / 2 + 0.42
	const Pq = Al.W / 2 + 0.42, P0 = AP( 0, Pq ), Pd = Al.w[ 1 ] / Al.w[ 0 ];
	const parapetA = ( d ) => P0[ 1 ] + ( d - P0[ 0 ] ) * Pd;
	const back = S.wall[ 1 ][ 1 ]; // (the back wall's face, a = 6.6)
	const lo = ( d ) => S.aW( d ) + ( d < S.patio.dWall ? 0.38 : 0.25 ), hi = ( d ) => Math.min( back, parapetA( d ) );
	// (to where the parapet's side meets the steps' ends)
	let d1 = S.patio.dWall;
	while ( hi( d1 + 0.01 ) > lo( d1 + 0.01 ) ) d1 += 0.01;
	const patio = { d0: S.wall[ 0 ][ 0 ], d1, lo, hi };
	// the square's polygon, round from the far end's back corner by the planter
	const left = Al.W / 2, wEnd = S.wall.at( - 1 );
	const pts = [ [ B[ 0 ][ 0 ] - OUT, B[ 0 ][ 1 ] ], B[ 0 ], B[ 1 ], B[ 2 ], B[ 3 ], wEnd, AP( TOP, - left ), AP( TOP + OUT, - left ), AP( TOP + OUT, left ) ];
	pts.push( [ pts.at( - 1 )[ 0 ] - 1.2, B[ 1 ][ 1 ] + OUT ], [ B[ 1 ][ 0 ] - OUT, B[ 1 ][ 1 ] + OUT ] );
	// (open: past them the ground eases to the square's level; 'edge': only within, the ground outside left be)
	const open = [ 'edge', false, false, false, false, false, true, true, true, true, true ];
	return { patio, square: { pts, open } };

}

// the back line of a wall whose face runs along pts (its face on the right going along, its back th behind it):
// each corner where the back lines of the stretches either side meet, the ends square
function wallBackLine( pts, th ) {

	const seg = [];
	for ( let i = 0; i + 1 < pts.length; i ++ ) {

		const A = pts[ i ], B = pts[ i + 1 ], L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] ), t = [ ( B[ 0 ] - A[ 0 ] ) / L, ( B[ 1 ] - A[ 1 ] ) / L ];
		seg.push( { p: [ A[ 0 ] - t[ 1 ] * th, A[ 1 ] + t[ 0 ] * th ], t } );

	}

	return pts.map( ( P, j ) => {

		if ( j === 0 ) return seg[ 0 ].p;
		const s0 = seg[ j - 1 ];
		if ( j === pts.length - 1 ) return [ P[ 0 ] - s0.t[ 1 ] * th, P[ 1 ] + s0.t[ 0 ] * th ];
		// (where s0's back line meets the next's)
		const s1 = seg[ j ], den = s0.t[ 0 ] * s1.t[ 1 ] - s0.t[ 1 ] * s1.t[ 0 ];
		const r = ( ( s1.p[ 0 ] - s0.p[ 0 ] ) * s1.t[ 1 ] - ( s1.p[ 1 ] - s0.p[ 1 ] ) * s1.t[ 0 ] ) / den;
		return [ s0.p[ 0 ] + s0.t[ 0 ] * r, s0.p[ 1 ] + s0.t[ 1 ] * r ];

	} );

}

export function santaMariaTravessa() {

	const st = OSM.streets.find( ( q ) => q.id === 147555795 );
	if ( ! st ) return null;
	const A = st.pts.at( - 1 ), B = st.pts.at( - 2 ), L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
	const u = [ ( B[ 0 ] - A[ 0 ] ) / L, ( B[ 1 ] - A[ 1 ] ) / L ], n = [ u[ 1 ], - u[ 0 ] ], skew = 0.33;
	const at = ( d, a ) => [ A[ 0 ] + u[ 0 ] * d + n[ 0 ] * a, A[ 1 ] + u[ 1 ] * d + n[ 1 ] * a ];
	const wall = [ [ - 6.0, 2.3 ], [ - 6.0, 6.6 ], [ 5.05, 6.6 ], [ 3.26, 9.57 ] ], wallTh = 0.6;
	// (the wall beside it, below where it ends at dWall, turns out toward the patio's far end, reaching the high
	// corner under the left window there: photo references/...-1541-ebe779fa-...)
	const aW = ( d ) => d < 3.8 ? 2.004 + 0.256 * ( 3.8 - d ) : 1.7 + 0.08 * d;
	const S = { A, u, n, skew, aR: - 2.4, aW, d0: 0.6, d1: 13, N: 6, rise: 0.17, at, atP: ( dp, a ) => at( dp - skew * a, a ),
		wallBack: wallBackLine( wall, wallTh ),
		// (the wall beside the street ends at dWall, its top there flush with the street: the patio's level)
		patio: { d0: - 7.6, d1: 10.8, a1: 8.0, dWall: 3.8 }, // (on under the wall's thickness and a little past it)
		// the retaining wall round the patio and up the alley's left side: its face's corners (d, a), 0.6 thick,
		// and its back's (mitred where it turns)
		wall, wallTh,
		alley: { base: [ 9.0, 2.3 ], w: [ - 0.5174, 0.8557 ], l: [ - 0.8557, - 0.5174 ], W: 2.3, len: 9.2, N: 10 } };
	// the bend's diagonal step (marked on a screenshot): its kerb from the corner of the house on the right going up,
	// across the junction to by the planter; above it the Travessa de Santa Maria's first tread, below it the Travessa
	// Arco da Cadeia's last, widened out to it. side( x, z ) > 0 above it
	const K1 = [ 45.59, - 22.21 ], K2 = [ 41.18, - 19.13 ];
	S.kink = { p1: K1, p2: K2, side: ( x, z ) => ( K2[ 0 ] - K1[ 0 ] ) * ( z - K1[ 1 ] ) - ( K2[ 1 ] - K1[ 1 ] ) * ( x - K1[ 0 ] ) };
	// the steps' outer edge round the bend (drawn on a screenshot): up the Travessa Arco da Cadeia's left side
	// from its fourth kerb from the top, round to where the low wall meets the Travessa de Santa Maria's second
	// kerb. The kerbs end at it; past it the ground runs on smooth, without steps. dist( x, z ): how far in from
	// it toward the steps (< 0 past it)
	const EP = [ [ 47.05, - 14.75 ], [ 45.38, - 15.72 ], [ 43.97, - 16.58 ], [ 42.53, - 17.38 ], [ 41.70, - 18.03 ], [ 41.00, - 18.96 ], [ 40.57, - 20.21 ], [ 40.59, - 21.47 ], [ 41.07, - 23.03 ] ];
	const ext = ( P, Q, l ) => { const L = Math.hypot( P[ 0 ] - Q[ 0 ], P[ 1 ] - Q[ 1 ] ); return [ P[ 0 ] + ( P[ 0 ] - Q[ 0 ] ) / L * l, P[ 1 ] + ( P[ 1 ] - Q[ 1 ] ) / L * l ]; };
	EP.unshift( ext( EP[ 0 ], EP[ 1 ], 4 ) );
	EP.push( ext( EP.at( - 1 ), EP.at( - 2 ), 2 ) );
	const rawDist = ( x, z ) => {

		let best = Infinity, sg = 1;
		for ( let i = 0; i + 1 < EP.length; i ++ ) {

			const A = EP[ i ], B = EP[ i + 1 ], ex = B[ 0 ] - A[ 0 ], ez = B[ 1 ] - A[ 1 ], L2 = ex * ex + ez * ez;
			const t = Math.max( 0, Math.min( 1, ( ( x - A[ 0 ] ) * ex + ( z - A[ 1 ] ) * ez ) / L2 ) ), dx = x - A[ 0 ] - ex * t, dz = z - A[ 1 ] - ez * t, d = Math.hypot( dx, dz );
			if ( d < best ) { best = d; sg = Math.sign( ex * dz - ez * dx ) || 1; }

		}

		return best * sg;

	};
	const inSign = Math.sign( rawDist( ...K1 ) );
	S.edge = { pts: EP, dist: ( x, z ) => rawDist( x, z ) * inSign };
	S.plates = smPlates( S );
	return S;

}
export const VALE_STEPS = { o: [ 95.4, - 46.79 ], t: [ 0.4315, - 0.9021 ], n: [ - 0.9021, - 0.4315 ], N: 6, run: 3.0, width: 2.6, stretch: 1.5, apron: 0.9, street: [ 97.66, - 46.8 ] };
// the height at du out from the face, dv along it from the foot (null: not the steps'), given the levels
// (level( k ): step k's, 0 the street's, N the lane's); and how far out round the curves (r, past the apron
// eased into the ground), and the outermost ramp's height there
export function valeStepsAt( du, dv, level ) {

	const V = VALE_STEPS, tread = V.run / V.N, half = V.N / 2, dvc = ( V.N - 1 ) / 2 * tread;
	if ( du < 0 ) return null;
	if ( du <= V.width ) {

		if ( dv < 0 || dv > V.run ) return null;
		return { y: level( Math.min( V.N, Math.floor( dv / tread ) + 1 ) ), r: 0, outer: 0 };

	}

	// round the curves: f from 0 (the way out's side) to 1 (the lane's); the curve joining fronts k and
	// N + 1 - k has radius dvc - ( k - 1 ) * tread, and inside b of them the ground ramps from step b's level
	// to step N - b's
	const x = ( du - V.width ) / V.stretch, y = dv - dvc, r = Math.hypot( x, y ), f = Math.atan2( x, - y ) / Math.PI;
	const outer = level( 0 ) + ( level( V.N ) - level( 0 ) ) * f;
	if ( r > dvc + V.apron ) return { y: null, r, outer };
	const b = Math.max( 0, Math.min( half, Math.floor( half + 0.5 - r / tread ) ) );
	return { y: level( b ) + ( level( V.N - b ) - level( b ) ) * f, r, outer };

}

export const VALE_LANE = { pts: [ [ 91.2, - 47.1 ], [ 79, - 18 ] ], half: 3.0, ease: 3.0 };
export const PORTA_DO_VALE_STREETS = [ 298876450, 652293878, 256341205, 298876363, 64805009 ];
// Travessa do Beneficiado Faustino das Neves, off the Calçada da Misericórdia across from the top of Porta
// Este's flight (photo references/...-ruaperpendiculara): a narrow alley climbing west in long cobbled steps,
// a house on its left (south), a walled garden's tall wall on its right (north). From its foot to where
// the wall ends; the wall's line
export const BENEFICIADO = { from: [ 39.9, 39.3 ], to: [ 20.6, 41.2 ], wall: [ [ 37.4, 38.2 ], [ 20.6, 40.1 ] ] };
// the Calçada da Misericórdia from the same corner up toward Santa Maria (photo
// references/...-whatsapp-image-2026-10-21-at-10-05-24): an even cobbled climb between the same walled garden
// (west) and a house (east); the garden's east wall, and the house's corner with its faces
export const MISERICORDIA = { from: [ 39.9, 39.3 ], to: [ 29.8, 21.5 ], wall: [ [ 37.4, 38.2 ], [ 32.5, 30.3 ] ], corner: [ 37.8, 33.5 ] };
// the top of the Calçada da Misericórdia, going down east from the corner of Praça de Santa Maria by the
// museum toward the Igreja da Misericórdia (photo references/...-2fa087ec-...): a wide alley in long cobbled
// steps, a white wall with a blue foot and an iron handrail on its right going down (south), a tall white
// wall with a red foot on its left (the walled garden's, OSM), down to the corner where it turns north (ramp)
// in long steps down to the Largo da Misericórdia; beside it the wayside cross on its block (cross), and past
// that the straight flight of stone steps up from the Largo along the terrace's east wall (stair, x0..x1, from
// zb up to zt; photo references/...-2241-814e8453-...)
export const SANTA_MARIA_STEPS = { from: [ 9.8, - 11.3 ], to: [ 24.0, - 11.0 ], north: [ [ 8.6, - 8.4 ], [ 21.7, - 9.6 ] ], south: [ [ 13.0, - 13.6 ], [ 26.3, - 13.3 ] ],
	ramp: { from: [ 23.1, - 10.6 ], to: [ 23.1, - 1.6 ], HALF: 1.4 }, cross: { x: 25.3, z: - 9.4, w: 1.8, d: 2.4 }, stair: { x0: 26.3, x1: 28.2, zb: - 7.0, zt: - 18.5 }, // (zb: three steps out in front of the cross's block, photo -1018-)
	// a level passage from the ramp across the stair just behind the cross (z0..z1), level with the top of the
	// cross's block and of the stair's first flight; along the stair it runs on to the L the terrace's wall makes
	// (zL), where the second flight starts (photo references/...-1018-...)
	// (the steps up to it from the corner run along the back of the cross's block, from its one corner to the
	// other, reaching the top where they meet the stair: x0 - run .. x0)
	landing: { x0: 26.3, z0: - 10.6, z1: - 11.3, zL: - 13.3, run: 1.9 },
	forecourt: { poly: [ [ 21, 9.2 ], [ 26, 10.5 ], [ 24.65, 2.6 ], [ 22.95, 2.25 ] ] }, // (the tower's west and east corners, then the tip)
	lane: { pts: [ [ 23.5, 2.6 ], [ 21.5, 4.6 ], [ 20.4, 7.6 ], [ 17.4, 16.4 ], [ 16.6, 18.6 ] ], HALF: 1.6, wall: [ [ 21.25, 0.6 ], [ 20.2, 4.0 ], [ 17.0, 13.4 ], [ 16.0, 16.4 ] ] } };
// Praça de Santa Maria's lower square (photo references/...-1113-814e8453-...): a level floor of calçada in the
// U of the old retaining wall (OSM: the south arm, the long west side with the Chafariz in it, the north arm; -z is north),
// the terrace behind it a man's height higher, the Pelourinho on it; the lanes either side fall east along the
// arms. floor: the lower square east to where it eases back onto the ground (x); terrace: how far back it runs
// level from the wall to the houses' fronts (x0, easing under them by x1), and how much higher (the wall stands
// 0.75 m over it, photo -1350-); it is Rua Direita: level across, it climbs north from north[ 0 ] (z) to the
// north arm's corner by north[ 1 ] m, and runs on into the street's ground past its ends (ends: from the
// south corner's paving to z, and from the north corner to z); fountain: its middle along the west side (z), the
// Pelourinho behind it
export const SANTA_MARIA_SQUARE = { wall: [ [ 1.8, - 28.4 ], [ - 8.3, - 30 ], [ - 6.8, - 54.2 ], [ 4.9, - 53.4 ] ],
	floor: { x0: 6, x1: 10 }, terrace: { x0: - 14.6, x1: - 16, rise: 2.1, north: [ - 44, 0.4 ], ends: [ - 27.6, - 23.6, - 62 ] }, fountain: { z: - 41.95 } };
// the chapel before the Igreja de Santa Maria's bell tower (photo references/...-2003-be0365f0-...): its front to
// the square at x, a metre behind the church's, from z0 to z1; its eave (Town builds it gabled to the square,
// Walls dresses its front)
export const SANTA_MARIA_CHAPEL = { x: 20.2, z0: - 40.1, z1: - 35.2, eave: 59.8 };
// the stairs by the Biblioteca Municipal (photo references/...-escadariabiblioteca): west from Rua Padre Nunes
// Tavares up between the library's walled yard (north) and the garden of São Pedro (south), to a landing at
// the church's front with the Largo de São João de Deus on its right. Its sides: the yard's wall and the
// garden's (OSM), x0 > x1, z at each end
export const BIBLIOTECA = { north: [ [ 43.2, 67.1 ], [ 34.2, 67.6 ], [ 23.8, 67.6 ] ], south: [ [ 42.7, 72.8 ], [ 34.2, 73.6 ], [ 23.8, 73.6 ] ], xb: 42.6, xt: 27.4, xw: 23.8 };

// the walled garden on the left going down Rua Direita from the Igreja de São Tiago (photo references/
// ...-1614-9ff7a690-...): its wall, from where it meets the house down the street, north along Rua Direita to the
// gate pillar at its corner, then east along the top of Rua Coronel Pacheco (OSM's village_green); street: Rua
// Direita's line beside it, south to north
export const SAO_TIAGO_GARDEN = { wall: [ [ - 9.75, - 115.6 ], [ - 10.0, - 142.0 ], [ - 4.2, - 139.8 ], [ 8.5, - 128.0 ] ],
	street: [ [ - 12.4, - 116.6 ], [ - 13.0, - 141.8 ], [ - 13.5, - 149.4 ] ] };

// the Igreja de São Tiago's front to its square (photo references/...-1636-a8f2c683-...): the face from its west
// corner a toward b; the steps up to its door run along it, descending east from a landing at the door, their
// outer corner rounded: step k (0 the landing, to N - 1) is s (along the face from a) <= sC + r( k ) and d (out
// from it) <= dC + r( k ), r( k ) = r0 + k * tread, from s = w; its top top - k * rise, rise from the street
// (street) up to top in N risers
export const SAO_TIAGO_STEPS = { a: [ - 20.2, - 169.0 ], b: [ - 2.7, - 172.7 ], sC: 6.75, dC: 1.4, r0: 0.6, tread: 0.35, w: 5.0, N: 9, top: 69.2, street: 67.3 };

export class TerrainData {

	constructor( dem, seed = 7 ) {

		this.dem = dem;
		this.size = WORLD.terrainSize;
		this.res = RES;
		this.texel = this.size / this.res;
		this.origin = - this.size / 2;
		this.noise = new Noise2D( seed );
		this.noise2 = new Noise2D( seed * 31 + 5 );
		const n = this.res * this.res;
		this.heights = new Float32Array( n );
		this.rock = new Float32Array( n );
		this.sand = new Uint8Array( n );
		this.path = new Uint8Array( n );
		this.gully = new Uint8Array( n );
		this.scarp = new Uint8Array( n );
		this.pads = [];
		this.timings = {};

		let t = performance.now();
		const mark = ( k ) => {

			const now = performance.now();
			this.timings[ k ] = now - t;
			t = now;

		};

		this.wallInfo = curtainWall();
		this.townPoly = this.wallInfo.poly;
		this.wallIndex = new SegmentIndex( [ this.wallInfo.line ], 16 );
		this._base();
		mark( 'base' );
		this._town();
		mark( 'town' );
		this._wallProfile();
		this._shapeWall();
		this._portaDaVilaFloor();
		this._travessaPoco();
		this._senhoraDaGraca();
		this._beneficiado();
		this._misericordia();
		this._cadeiaLane();
		this._santaMariaTravessa();
		this._santaMariaSquare();
		this._santaMariaSteps();
		this._escadariaBiblioteca();
		this._saoTiagoGarden();
		this._saoTiagoSteps();
		this._pvLaneLevel();
		this._pvClimb();
		this._valeLane();
		this._valeSteps();
		mark( 'wall' );
		this._streets();
		this._landcover();
		this._weeds();
		mark( 'masks' );
		this.buildMinMax();
		mark( 'minmax' );

	}

	// ------------------------------------------------------------------ generation

	idx( x, z ) {

		const i = Math.floor( ( x - this.origin ) / this.texel ), j = Math.floor( ( z - this.origin ) / this.texel );
		if ( i < 0 || j < 0 || i >= this.res || j >= this.res ) return - 1;
		return j * this.res + i;

	}

	// the DEM, with a little relief on open ground (furrows / tussocks the 30 m data can't show)
	_base() {

		const { res, texel, origin, heights, dem } = this;
		const nz = this.noise;
		// on a 2 m lattice: the LiDAR detail grid's samples where it covers (it lies on the same lattice),
		// else the bicubic of the 10 m grid; then bilinear to 1 m (smooth either way)
		const C = res / 2 + 1, cs = texel * 2;
		const coarse = new Float32Array( C * C ), lidar = this.lidar = new Float32Array( C * C );
		const d = dem.detail;
		for ( let j = 0; j < C; j ++ ) for ( let i = 0; i < C; i ++ ) {

			const x = origin + i * cs, z = origin + j * cs;
			const di = d ? Math.round( ( x - d.x0 ) / d.step ) : - 1, dj = d ? Math.round( ( z - d.z0 ) / d.step ) : - 1;
			if ( di >= 0 && dj >= 0 && di < d.nx && dj < d.nz ) {

				coarse[ j * C + i ] = d.data[ dj * d.nx + di ];
				lidar[ j * C + i ] = d.w[ dj * d.nx + di ];

			} else coarse[ j * C + i ] = sampleGrid( dem.near, x, z );

		}

		for ( let j = 0; j < res; j ++ ) {

			const z = origin + ( j + 0.5 ) * texel;
			const fz = ( j + 0.5 ) / 2, jz = Math.min( C - 2, Math.floor( fz ) ), tz = fz - jz;
			for ( let i = 0; i < res; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel;
				const fx = ( i + 0.5 ) / 2, ix = Math.min( C - 2, Math.floor( fx ) ), tx = fx - ix;
				const k = jz * C + ix;
				const h = ( coarse[ k ] * ( 1 - tx ) + coarse[ k + 1 ] * tx ) * ( 1 - tz ) + ( coarse[ k + C ] * ( 1 - tx ) + coarse[ k + C + 1 ] * tx ) * tz;
				// gentle undulation where the DSM is smooth at this scale (the LiDAR has the real thing)
				// + a hint of soil roughness
				const r = nz.fbm( x / 60, z / 60, 3 ) * 0.9 * ( 1 - lidar[ k ] ) + nz.noise( x / 7, z / 7 ) * 0.12;
				heights[ j * res + i ] = h + r;

			}

		}

	}

	// inside-the-walls mask (scarp) and the ground there: the DSM averages roofs into the town's
	// ground, so the streets inside sit a little lower than the raw surface
	_town() {

		const { res, texel, origin, heights, scarp } = this;
		const poly = this.townPoly;
		let x0 = Infinity, x1 = - Infinity, z0 = Infinity, z1 = - Infinity;
		for ( const [ x, z ] of poly ) {

			x0 = Math.min( x0, x ); x1 = Math.max( x1, x ); z0 = Math.min( z0, z ); z1 = Math.max( z1, z );

		}

		this.townBounds = { x0, x1, z0, z1 };
		// scanline fill of the town polygon
		const inside = this.inside = new Uint8Array( res * res );
		const j0 = Math.max( 0, Math.floor( ( z0 - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( z1 - origin ) / texel ) );
		for ( let j = j0; j <= j1; j ++ ) {

			const z = origin + ( j + 0.5 ) * texel;
			const xs = [];
			for ( let a = 0, b = poly.length - 1; a < poly.length; b = a ++ ) {

				const [ xa, za ] = poly[ a ], [ xb, zb ] = poly[ b ];
				if ( ( za > z ) !== ( zb > z ) ) xs.push( xa + ( z - za ) / ( zb - za ) * ( xb - xa ) );

			}

			xs.sort( ( a, b ) => a - b );
			for ( let q = 0; q + 1 < xs.length; q += 2 ) {

				const i0 = Math.max( 0, Math.ceil( ( xs[ q ] - origin ) / texel - 0.5 ) ), i1 = Math.min( res - 1, Math.floor( ( xs[ q + 1 ] - origin ) / texel - 0.5 ) );
				for ( let i = i0; i <= i1; i ++ ) inside[ j * res + i ] = 1;

			}

		}

		for ( let k = 0; k < res * res; k ++ ) if ( inside[ k ] ) scarp[ k ] = 255;

		// The surface model is lumpy in the town (roofs and gardens averaged in): smooth the ground
		// inside the walls (and just round them) into the ridge's shape, a bit below the raw surface.
		// The LiDAR is the bare ground already, so where it covers, it's left as it is.
		const lidarAt = ( gi, gj ) => this.lidar[ Math.min( res / 2, gj >> 1 ) * ( res / 2 + 1 ) + Math.min( res / 2, gi >> 1 ) ];
		const M = 40;
		const ci0 = Math.max( 0, Math.floor( ( x0 - M - origin ) / texel ) ), ci1 = Math.min( res - 1, Math.ceil( ( x1 + M - origin ) / texel ) );
		const cj0 = Math.max( 0, Math.floor( ( z0 - M - origin ) / texel ) ), cj1 = Math.min( res - 1, Math.ceil( ( z1 + M - origin ) / texel ) );
		const w = ci1 - ci0 + 1, hgt = cj1 - cj0 + 1, n = Math.max( w, hgt );
		const crop = new Float32Array( n * n ), mask = new Float32Array( n * n );
		for ( let j = 0; j < n; j ++ ) for ( let i = 0; i < n; i ++ ) {

			const gi = Math.min( ci1, ci0 + i ), gj = Math.min( cj1, cj0 + j );
			crop[ j * n + i ] = heights[ gj * res + gi ];
			mask[ j * n + i ] = inside[ gj * res + gi ];

		}

		const smooth = boxBlur2( crop, n, 9 );
		const soft = boxBlur2( mask, n, 6 );
		for ( let j = 0; j < hgt; j ++ ) for ( let i = 0; i < w; i ++ ) {

			const k = ( cj0 + j ) * res + ci0 + i;
			const t = Math.min( 1, soft[ j * n + i ] * 2 ) * ( 1 - lidarAt( ci0 + i, cj0 + j ) );
			if ( t > 0 ) heights[ k ] = lerp( heights[ k ], smooth[ j * n + i ] - 1.5, t );

		}

	}

	// Gates: where streets cross the curtain (the street passes under an arch in the wall)
	_gates() {

		this.gates = this.gatesFor( this.wallInfo.line );

	}

	gatesFor( line ) {

		const gates = [];
		for ( const st of OSM.streets ) {

			if ( ! ( st.highway in STREET_HALF ) || st.tunnel ) continue;
			for ( let i = 0; i + 1 < st.pts.length; i ++ ) {

				const hit = segIntersect( st.pts[ i ], st.pts[ i + 1 ], line );
				if ( hit && ! gates.some( ( g ) => Math.hypot( g.x - hit[ 0 ], g.z - hit[ 1 ] ) < 12 ) ) {

					const half = Math.max( 1.4, Math.min( 2.2, STREET_HALF[ st.highway ] ) );
					gates.push( { x: hit[ 0 ], z: hit[ 1 ], y: this.heightAt( hit[ 0 ], hit[ 1 ] ), half, street: st.name || st.highway, highway: st.highway } );

				}

			}

		}

		return gates;

	}

	// Wall-walk height along a wall line (2 m samples): a few metres above the ground just inside, and
	// at least ~8 m above the ground just outside; smoothed along the wall, with the slope kept to what
	// flights of steps can take, and room for an arch over each gate. Returns { pts, length, outward }:
	// pts [{ x, z, s, nx, nz (outward normal), dx, dz (tangent), gi, ge (ground in / out), top }].
	// caps [{ x, z, r, y }]: no higher than y within r (the slope limit eases the wall down to it).
	profile( lineIn, outward, { gates = [], aboveIn = 3.2, aboveOut = 7.5, closed = false, caps = [] } = {} ) {

		const line = resample( lineIn, 2 );
		const pts = [];
		let s = 0;
		const n = line.length;
		for ( let i = 0; i < n; i ++ ) {

			const ia = closed ? ( i - 1 + n ) % n : Math.max( 0, i - 1 ), ib = closed ? ( i + 1 ) % n : Math.min( n - 1, i + 1 );
			const a = line[ ia ], b = line[ ib ];
			let dx = b[ 0 ] - a[ 0 ], dz = b[ 1 ] - a[ 1 ];
			const L = Math.hypot( dx, dz ) || 1;
			dx /= L; dz /= L;
			const nx = dz * outward, nz = - dx * outward; // outward normal
			if ( i > 0 ) s += Math.hypot( line[ i ][ 0 ] - line[ i - 1 ][ 0 ], line[ i ][ 1 ] - line[ i - 1 ][ 1 ] );
			const [ x, z ] = line[ i ];
			let gi = - Infinity;
			for ( const d of [ 4, 7, 10 ] ) gi = Math.max( gi, this.heightAt( x - nx * d, z - nz * d ) );
			const ge = this.heightAt( x + nx * 12, z + nz * 12 );
			pts.push( { x, z, s, nx, nz, dx, dz, gi, ge } );

		}

		// raw top, then a moving average (~16 m) and a slope limit (1 : 2.5)
		const raw = pts.map( ( p ) => {

			let t = Math.max( p.gi + aboveIn, p.ge + aboveOut );
			for ( const g of gates ) {

				const d = Math.hypot( g.x - p.x, g.z - p.z );
				if ( d < 14 ) t = Math.max( t, g.y + 6.4 - Math.max( 0, d - 4 ) * 0.15 );

			}

			return t;

		} );
		const at = ( i ) => raw[ closed ? ( i + n ) % n : clamp( i, 0, n - 1 ) ];
		const sm = raw.map( ( _, i ) => {

			let sum = 0, w = 0;
			for ( let k = - 4; k <= 4; k ++ ) {

				const wk = 1 - Math.abs( k ) / 5;
				sum += at( i + k ) * wk; w += wk;

			}

			return Math.max( sum / w, raw[ i ] - 0.6 );

		} );

		for ( const c of caps ) pts.forEach( ( p, i ) => {

			if ( Math.hypot( p.x - c.x, p.z - c.z ) < c.r ) sm[ i ] = Math.min( sm[ i ], c.y );

		} );
		const maxRise = 2 / 2.5;
		for ( let pass = 0; pass < ( closed ? 2 : 1 ); pass ++ ) {

			for ( let i = 1; i < n; i ++ ) sm[ i ] = Math.min( sm[ i ], sm[ i - 1 ] + maxRise );
			for ( let i = n - 2; i >= 0; i -- ) sm[ i ] = Math.min( sm[ i ], sm[ i + 1 ] + maxRise );

		}

		pts.forEach( ( p, i ) => {

			p.top = sm[ i ];

		} );
		return { pts, length: s, outward, closed };

	}

	_wallProfile() {

		this._gates();
		// the floor of Porta da Vila's tower is level (photo references/...-entreportas4) with Rua Direita
		// inside its inner arch; the outer arch (and the square before it) comes down to it
		const pv = this.gates.find( ( g ) => g.street === 'Rua Porta da Vila' );
		if ( pv ) this.pvFloor = pv.y = this.heightAt( - 51.1, 225 );
		// at Porta da Vila the curtain comes down to the gate tower's height, so the steps inside reach it
		const caps = pv ? [ { x: pv.x, z: pv.z, r: 7, y: pv.y + 8 } ] : [];
		this.wall = this.profile( this.wallInfo.line, this.wallInfo.outward, { gates: this.gates, caps } );

	}

	// wall profile at the point of the curtain nearest (x, z): { p, d, side (+1 outside), t }
	wallNearest( x, z, radius = 40 ) {

		const near = this.wallIndex.nearest( x, z, radius );
		if ( ! near ) return null;
		const { a, b } = near.seg;
		const ex = b[ 0 ] - a[ 0 ], ez = b[ 1 ] - a[ 1 ];
		const cross = ( ez * ( x - a[ 0 ] ) - ex * ( z - a[ 1 ] ) ) * this.wallInfo.outward;
		// profile sample by arc length (2 m spacing)
		const pts = this.wall.pts;
		let best = null, bd = Infinity;
		const cx = a[ 0 ] + ex * near.t, cz = a[ 1 ] + ez * near.t;
		// pts are dense: search near the matching index range
		const guess = this._wallGuess || 0;
		for ( let k = 0; k < pts.length; k ++ ) {

			const q = pts[ ( guess + k ) % pts.length ];
			const dd = ( q.x - cx ) * ( q.x - cx ) + ( q.z - cz ) * ( q.z - cz );
			if ( dd < bd ) {

				bd = dd; best = q;
				if ( dd < 1.1 ) break;

			}

		}

		this._wallGuess = pts.indexOf( best );
		return { p: best, d: near.d, side: cross >= 0 ? 1 : - 1 };

	}

	// pull the ground at the wall's outer foot down: the curtain stands 8-12 m above it, falling back
	// to the natural slope over ~20 m. Gates keep their ramps.
	_shapeWall() {

		const { res, texel, origin, heights } = this;
		const b = this.townBounds;
		const R = 26;
		// (what the ground was, for the streets along the walls' foot that keep it: _senhoraDaGraca)
		this.unshaped = heights.slice();
		const i0 = Math.max( 0, Math.floor( ( b.x0 - R - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( b.x1 + R - origin ) / texel ) );
		const j0 = Math.max( 0, Math.floor( ( b.z0 - R - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( b.z1 + R - origin ) / texel ) );
		const nz = this.noise2;
		// the square outside Porta da Vila: level with the gate, back to the natural ground 16-28 m out
		const pv = this.gates.find( ( g ) => g.street === 'Rua Porta da Vila' );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const k = j * res + i;
			if ( this.inside[ k ] ) continue;
			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const w = this.wallNearest( x, z, R );
			if ( ! w ) continue;
			let gateK = 1;
			for ( const g of this.gates ) gateK = Math.min( gateK, smoothstep( 6, 16, Math.hypot( g.x - x, g.z - z ) ) );
			const drop = 9.5 + nz.fbm( w.p.s / 40, 3.7, 2 ) * 3;
			const target = w.p.top - drop;
			const k2 = smoothstep( 1.5, R, w.d );
			const h = heights[ k ];
			const shaped = Math.min( h, lerp( target, h, k2 ) );
			heights[ k ] = lerp( h, shaped, gateK );
			if ( pv ) {

				const d = Math.hypot( pv.x - x, pv.z - z );
				if ( d < 28 ) heights[ k ] = lerp( pv.y, heights[ k ], smoothstep( 16, 28, d ) );

			}

		}

	}

	// Porta da Vila's tower: its floor level with Rua Direita inside. Just inside, between Rua Direita and the
	// lane going down on the right, a small square stands two high steps above the street.
	// Outside, the square is level with the gate, and so is Rua Porta da Vila for its ~150 m south to the
	// road (it only comes up to the far end's ground); Rua do Cemitério climbs away from it on the right
	// and runs on above it, behind a retaining wall.
	_portaDaVilaFloor() {

		const F = this.pvFloor;
		if ( F === undefined ) return;
		const { res, texel, origin, heights } = this;
		const level = ( k ) => {

			heights[ k ] = F;

		};
		this._fill( PORTA_DA_VILA_TOWER, level );
		// the square: level, eased back to the ground around it over 14 m
		const SQ = PORTA_DA_VILA_SQUARE, EASE = 14;
		const xs = SQ.map( ( q ) => q[ 0 ] ), zs = SQ.map( ( q ) => q[ 1 ] );
		for ( let j = Math.floor( ( Math.min( ...zs ) - EASE - origin ) / texel ); j <= Math.ceil( ( Math.max( ...zs ) + EASE - origin ) / texel ); j ++ ) for ( let i = Math.floor( ( Math.min( ...xs ) - EASE - origin ) / texel ); i <= Math.ceil( ( Math.max( ...xs ) + EASE - origin ) / texel ); i ++ ) {

			const k = j * res + i;
			if ( this.inside[ k ] ) continue;
			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			let d = 0;
			if ( ! pointInPolygon( x, z, SQ ) ) {

				d = Infinity;
				for ( let e = 0; e + 1 < SQ.length; e ++ ) d = Math.min( d, segmentDistance( x, z, SQ[ e ], SQ[ e + 1 ] )[ 0 ] );

			}

			heights[ k ] = lerp( F, heights[ k ], smoothstep( 0, EASE, d ) );

		}
		// the street from the gate: its pieces joined end to end, then a level band along it
		const pieces = OSM.streets.filter( ( st ) => st.name === 'Rua Porta da Vila' && st.highway === 'residential' ).map( ( st ) => st.pts );
		const road = [ [ - 58, 235 ] ];
		for ( let guard = 0; guard < 8 && pieces.length; guard ++ ) {

			const end = road[ road.length - 1 ];
			const i = pieces.findIndex( ( q ) => Math.hypot( q[ 0 ][ 0 ] - end[ 0 ], q[ 0 ][ 1 ] - end[ 1 ] ) < 2 || Math.hypot( q[ q.length - 1 ][ 0 ] - end[ 0 ], q[ q.length - 1 ][ 1 ] - end[ 1 ] ) < 2 );
			if ( i < 0 ) break;
			const q = pieces.splice( i, 1 )[ 0 ];
			const pts = Math.hypot( q[ 0 ][ 0 ] - end[ 0 ], q[ 0 ][ 1 ] - end[ 1 ] ) < 2 ? q : q.slice().reverse();
			road.push( ...pts.slice( 1 ) );

		}

		if ( road.length > 2 ) {

			const cum = [ 0 ];
			for ( let i = 1; i < road.length; i ++ ) cum.push( cum[ i - 1 ] + Math.hypot( road[ i ][ 0 ] - road[ i - 1 ][ 0 ], road[ i ][ 1 ] - road[ i - 1 ][ 1 ] ) );
			const L = cum[ cum.length - 1 ], far = road[ road.length - 1 ];
			const yEnd = this.heightAt( far[ 0 ], far[ 1 ] );
			const HALF = 4, SOFT = 7;
			const target = new Float32Array( heights.length ).fill( NaN ), weight = new Float32Array( heights.length );
			for ( let i = 0; i + 1 < road.length; i ++ ) this._stroke( [ road[ i ], road[ i + 1 ] ], HALF, SOFT, ( k, t ) => {

				if ( t <= weight[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const [ , u ] = segmentDistance( x, z, road[ i ], road[ i + 1 ] );
				const s = cum[ i ] + u * ( cum[ i + 1 ] - cum[ i ] );
				weight[ k ] = t;
				target[ k ] = lerp( F, yEnd, smoothstep( 0, 1, s / L ) );

			} );
			for ( let k = 0; k < heights.length; k ++ ) if ( weight[ k ] > 0 && ! this.inside[ k ] ) heights[ k ] = lerp( heights[ k ], target[ k ], weight[ k ] );

			// Rua do Cemitério runs beside it on the right, higher, behind a retaining wall: from the fork it
			// ramps up to 2.5 m over the street, then the wall rises slowly to 3.3 m at the far end
			const near = ( line, cl, x, z ) => {

				let best = null;
				for ( let i = 0; i + 1 < line.length; i ++ ) {

					const [ d, u ] = segmentDistance( x, z, line[ i ], line[ i + 1 ] );
					if ( ! best || d < best.d ) best = { d, u, i, s: cl[ i ] + u * ( cl[ i + 1 ] - cl[ i ] ) };

				}

				return best;

			};
			const streetY = ( x, z ) => lerp( F, yEnd, smoothstep( 0, 1, near( road, cum, x, z ).s / L ) );
			const W = CEMITERIO_WALL, cw = [ 0 ];
			for ( let i = 1; i < W.length; i ++ ) cw.push( cw[ i - 1 ] + Math.hypot( W[ i ][ 0 ] - W[ i - 1 ][ 0 ], W[ i ][ 1 ] - W[ i - 1 ][ 1 ] ) );
			const LW = cw[ cw.length - 1 ], RAMP = 21;
			const rise = ( sw ) => sw < RAMP ? 2.5 * sw / RAMP : lerp( 2.5, 3.3, ( sw - RAMP ) / ( LW - RAMP ) );
			// which side is the upper street: the side of Rua do Cemitério
			const sideOf = ( i, x, z ) => Math.sign( ( W[ i + 1 ][ 0 ] - W[ i ][ 0 ] ) * ( z - W[ i ][ 1 ] ) - ( W[ i + 1 ][ 1 ] - W[ i ][ 1 ] ) * ( x - W[ i ][ 0 ] ) );
			const up = sideOf( near( W, cw, - 64, 290 ).i, - 64, 290 );
			const xs = W.map( ( q ) => q[ 0 ] ), zs = W.map( ( q ) => q[ 1 ] ), M = 16;
			for ( let j = Math.floor( ( Math.min( ...zs ) - M - origin ) / texel ); j <= Math.ceil( ( Math.max( ...zs ) + M - origin ) / texel ); j ++ ) for ( let i = Math.floor( ( Math.min( ...xs ) - M - origin ) / texel ); i <= Math.ceil( ( Math.max( ...xs ) + M - origin ) / texel ); i ++ ) {

				const k = j * res + i;
				if ( this.inside[ k ] ) continue;
				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const p = near( W, cw, x, z );
				if ( ( p.i === 0 && p.u <= 0 ) || ( p.i === W.length - 2 && p.u >= 1 ) ) continue; // beyond its ends
				const sd = p.d * ( sideOf( p.i, x, z ) === up ? 1 : - 1 );
				const wx = lerp( W[ p.i ][ 0 ], W[ p.i + 1 ][ 0 ], p.u ), wz = lerp( W[ p.i ][ 1 ], W[ p.i + 1 ][ 1 ], p.u );
				if ( sd > 0 ) heights[ k ] = lerp( heights[ k ], streetY( wx, wz ) + rise( p.s ), 1 - smoothstep( 8, M, sd ) );
				else if ( sd > - 2.5 ) heights[ k ] = streetY( x, z );

			}

			// for Walls: the wall's line, the street's level at its foot and its top (a 0.5 m parapet)
			this.cemiterioWall = W.map( ( q, i ) => {

				const y = streetY( q[ 0 ], q[ 1 ] );
				return { x: q[ 0 ], z: q[ 1 ], low: y, top: y + rise( cw[ i ] ) + 0.5 };

			} );

		}

		// inside the inner arch, level with it as far as the small square's front; the lane on the right,
		// from the square's wall to the houses, goes down from there in one even slope to the crossing
		this._fill( PV_FORK, level );
		const z0 = 213.6, z1 = 191, yC = this.heightAt( - 44.8, z1 );
		this._fill( PV_LANE, ( k ) => {

			const z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			heights[ k ] = lerp( F, yC, clamp( ( z0 - z ) / ( z0 - z1 ), 0, 1 ) );

		} );

		this._ornelas();
		this._ornelasEast();

		// the small square inside the inner arch: level, 0.6 m over the street. Walls builds its floor,
		// steps and walls and the stone column; the ground under it is left as it is
		const y = F + 0.6;
		this.praceta = { poly: PV_PRACETA, y };

	}

	// Rua Dom João de Ornelas (ORNELAS): a cars' slope from the square, 1.2 m down by S_W, then on down to
	// where it meets the ground again; beside it on its left the square, level, held up by a wall from W_START
	// (level with the end of the bollards across the street). this.ornelas tells Walls where the wall goes.
	_ornelas() {

		const F = this.pvFloor, { res, texel, origin, heights } = this;
		const R = ORNELAS, cum = [ 0 ];
		for ( let i = 1; i < R.length; i ++ ) cum.push( cum[ i - 1 ] + Math.hypot( R[ i ][ 0 ] - R[ i - 1 ][ 0 ], R[ i ][ 1 ] - R[ i - 1 ][ 1 ] ) );
		const L = cum[ cum.length - 1 ], end = R[ R.length - 1 ], yEnd = this.heightAt( end[ 0 ], end[ 1 ] );
		const HALF = 2.4, S0 = 0.5, S_W = 8, DROP = 1.2, yW = F - DROP, W_START = 3;
		const roadY = ( s ) => s <= S0 ? F : s < S_W ? lerp( F, yW, ( s - S0 ) / ( S_W - S0 ) ) : lerp( yW, yEnd, smoothstep( 0, 1, ( s - S_W ) / ( L - S_W ) ) * 0.4 + 0.6 * ( s - S_W ) / ( L - S_W ) );
		// position, direction (going down) and the left (the square's side) at s along the line
		const at = ( s ) => {

			let i = 0;
			while ( i < R.length - 2 && cum[ i + 1 ] < s ) i ++;
			const a = R[ i ], b = R[ i + 1 ], l = cum[ i + 1 ] - cum[ i ], t = ( s - cum[ i ] ) / l;
			const dx = ( b[ 0 ] - a[ 0 ] ) / l, dz = ( b[ 1 ] - a[ 1 ] ) / l;
			return { x: a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, z: a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t, dx, dz, lx: dz, lz: - dx };

		};
		// the wall's road face, a little off the road's left edge, from W_START to the house
		const WALL_OFF = HALF + 0.2, WALL_END = 24.8;
		const SOFT = 4;
		this._stroke( R, HALF, SOFT, ( k, t ) => {

			if ( this.inside[ k ] ) return;
			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			let best = null;
			for ( let i = 0; i + 1 < R.length; i ++ ) {

				const [ d, u ] = segmentDistance( x, z, R[ i ], R[ i + 1 ] );
				if ( ! best || d < best.d ) best = { d, s: cum[ i ] + u * ( cum[ i + 1 ] - cum[ i ] ) };

			}

			const p = at( best.s ), side = ( x - p.x ) * p.lx + ( z - p.z ) * p.lz;
			// on the square's side: the street's level reaches a little under what stands at its edge (the
			// square's kerb, the wall), so the ground doesn't slope out of their
			// faces; the square, level, beyond (Walls paves over the dip behind them)
			if ( side > 0 && best.s < WALL_END ) {

				const low = best.s < W_START ? HALF + 1 : WALL_OFF + 1;
				heights[ k ] = side <= low ? roadY( best.s ) : F;
				return;

			}

			if ( best.s > L - 0.5 ) t *= clamp( ( L + 3 - best.s ) / 3.5, 0, 1 );
			heights[ k ] = lerp( heights[ k ], roadY( best.s ), side > 0 ? 1 : t );

		} );
		this.ornelas = { at, roadY, F, S0, S_W, DROP, W_START, HALF, WALL_OFF, WALL_END, length: L };

	}

	// Travessa do Poço, in through Porta Este (photo references/...-deforaportaeste): two low steps in the
	// passage, a cobbled slope up from the arch, then a broad flight of steps between low whitewashed walls,
	// and on up to Rua Padre Nunes Tavares. s is along the lane from the gate (out < 0 < in); the walking
	// surface is surf( s ). this.portaEste tells Walls where the steps and the walls go.
	_travessaPoco() {

		const g = this.gates.find( ( q ) => Math.hypot( q.x - PORTA_ESTE[ 0 ], q.z - PORTA_ESTE[ 1 ] ) < 3 );
		const w = g && this.wallNearest( g.x, g.z );
		if ( ! w ) return;
		const { res, texel, origin, heights } = this;
		const nx = w.p.nx, nz = w.p.nz; // outward
		const OUT = 6, E = TRAVESSA_POCO_END;
		const line = [ [ g.x + nx * OUT, g.z + nz * OUT ], [ g.x, g.z ], E ];
		const cum = [ 0, OUT, OUT + Math.hypot( E[ 0 ] - g.x, E[ 1 ] - g.z ) ];
		const L = cum[ 2 ] - OUT;
		// position, direction (going in) and the left at s
		const at = ( s ) => {

			const i = s < 0 ? 0 : 1, a = line[ i ], b = line[ i + 1 ], l = cum[ i + 1 ] - cum[ i ], t = ( s + OUT - cum[ i ] ) / l;
			const dx = ( b[ 0 ] - a[ 0 ] ) / l, dz = ( b[ 1 ] - a[ 1 ] ) / l;
			return { x: a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t, z: a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t, dx, dz, lx: dz, lz: - dx };

		};
		const HALF = 2.0; // the lane between its walls
		const FACE = 1.4; // the curtain's faces from its line (Walls' W / 2)
		const yOut = this.heightAt( g.x + nx * FACE, g.z + nz * FACE ), yEnd = this.heightAt( E[ 0 ], E[ 1 ] );
		// two big steps up to the threshold outside (Walls builds them), then the passage's two low steps
		const OUT_RISE = 0.17, LOW = 0.13, y1 = yOut + 2 * OUT_RISE + LOW, y2 = y1 + LOW, STEP2 = - 0.1; // (the second at the town side's recess)
		// the flight: sixteen steps, most of the way up the lane (photos references/...-entradaportaeste,
		// -escadariaportaeste), a long gentle slope below it
		const SF = 17.2, N = 16, RISE = 0.17, TREAD = 0.42, ST = SF + N * TREAD;
		const yF0 = y2 + 0.11 * ( SF - FACE ), yF1 = yF0 + N * RISE;
		// the walking surface (on the flight, the line of its nosings)
		const surf = ( s ) => s < - FACE ? this.heightAt( at( s ).x, at( s ).z ) : s < STEP2 ? y1 : s < FACE ? y2
			: s < SF ? lerp( y2, yF0, ( s - FACE ) / ( SF - FACE ) ) : s < ST ? lerp( yF0, yF1, ( s - SF ) / ( ST - SF ) )
				: lerp( yF1, yEnd, smoothstep( 0, 1, ( s - ST ) / ( L - ST ) ) * 0.5 + 0.5 * ( s - ST ) / ( L - ST ) );
		// the ground: under the passage's slabs and the flight's blocks a little below them
		const groundY = ( s ) => s < FACE ? surf( s ) - 0.05 : s >= SF && s < ST ? surf( s ) - 0.25 : surf( s );
		const SOFT = 3;
		this._stroke( [ line[ 1 ], E ], HALF, SOFT, ( k, t ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const out = ( x - g.x ) * nx + ( z - g.z ) * nz;
			if ( out > FACE ) return; // beyond the outer face: the threshold's stroke below
			const [ , u ] = segmentDistance( x, z, line[ 1 ], E );
			const s = out > 0 ? - out : u * L;
			if ( s > L - 0.5 ) t *= clamp( ( L + 3 - s ) / 3.5, 0, 1 );
			heights[ k ] = lerp( heights[ k ], groundY( s ), t );

		} );
		// outside, the ground comes up to the threshold
		this._stroke( [ line[ 0 ], [ g.x + nx * FACE, g.z + nz * FACE ] ], 1.6, 2, ( k, t ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const d = ( x - g.x ) * nx + ( z - g.z ) * nz;
			heights[ k ] = lerp( heights[ k ], lerp( yOut, heights[ k ], smoothstep( FACE, OUT, d ) ), t );

		} );
		// on the left (south) a raised bed behind the lane's wall, level with its top, the plane trees in it
		// (photo references/...-entradaportaeste). Beside the flight it keeps the slope's grade, so the steps,
		// steeper, catch up with its wall about half way up: the wall ends there, a gap into the bed, then an
		// L-shaped wall level with the flight's top (a balustrade on it) runs up beside the flight's upper half
		// and turns to the house, holding up the street above the bed (marked on a screenshot). The bed falls
		// back to the ground beyond its back.
		const BED = 0.9, BED_W = 6.5, BACK = 2.5, GRADE = 0.11;
		const bedY = ( s ) => y2 + GRADE * ( Math.min( s, ST ) - FACE ) + BED;
		const BED_WALL_END = SF + ( BED + 0.15 ) / ( RISE / TREAD - GRADE ), L_START = BED_WALL_END + 1.0, BED_END = ST;
		const ux = ( E[ 0 ] - g.x ) / L, uz = ( E[ 1 ] - g.z ) / L, lx = uz, lz = - ux;
		const pad = HALF + BED_W + BACK;
		const xs = [ g.x, E[ 0 ], g.x + lx * pad, E[ 0 ] + lx * pad ], zs = [ g.z, E[ 1 ], g.z + lz * pad, E[ 1 ] + lz * pad ];
		const i0 = Math.max( 0, Math.floor( ( Math.min( ...xs ) - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs ) - origin ) / texel ) );
		const j0 = Math.max( 0, Math.floor( ( Math.min( ...zs ) - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( ...zs ) - origin ) / texel ) );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const s = ( x - g.x ) * ux + ( z - g.z ) * uz, d = ( x - g.x ) * lx + ( z - g.z ) * lz;
			if ( s < FACE + 0.2 || s > BED_END + 0.9 || d < HALF + 0.4 || d > HALF + BED_W + BACK ) continue;
			const k = j * res + i;
			// (rising behind the wall, so the 1 m texels don't lift the lane's edge in front of it; up to the
			// L-shaped wall's turn, flat right up to it, the rise to the street above behind it)
			const t = smoothstep( HALF + 0.4, HALF + 1.4, d ) * ( 1 - smoothstep( HALF + BED_W, HALF + BED_W + BACK, d ) ) * ( 1 - smoothstep( BED_END + 0.3, BED_END + 0.9, s ) );
			heights[ k ] = lerp( heights[ k ], bedY( s ), t );

		}

		// the street above the bed, beyond the L-shaped wall's turn: level with the wall's top (the flight's
		// top) a few metres back, then back to the ground
		const LTOP = yF1;
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const s = ( x - g.x ) * ux + ( z - g.z ) * uz, d = ( x - g.x ) * lx + ( z - g.z ) * lz;
			if ( s < BED_END + 0.9 || s > BED_END + 6 || d < HALF + 0.4 || d > HALF + BED_W + BACK ) continue;
			const k = j * res + i;
			const t = ( 1 - smoothstep( BED_END + 3, BED_END + 6, s ) ) * ( 1 - smoothstep( HALF + BED_W, HALF + BED_W + BACK, d ) );
			heights[ k ] = lerp( heights[ k ], LTOP - 0.03, t );

		}

		// on the right (north) of the flight a terrace, flat, held up by a tall wall along the flight and
		// across its foot (photo references/...-muroescadariaportaeste); level a little over the flight's
		// top, it falls back to the ground beyond its far sides
		const TERRACE = { s0: SF - 1.4, s1: ST + 1.6, depth: 15, y: yF1 + 0.9 }; // (depth: as far back as the corner wall runs)
		const largo = OSM.streets.find( ( st ) => st.name === 'Largo Doutor João Lourenço' );
		{

			const T0 = TERRACE, dIn = HALF + 0.4, dOut = HALF + T0.depth, FALL = 3;
			const pad2 = dOut + FALL, xs2 = [], zs2 = [];
			for ( const sv of [ T0.s0, T0.s1 + FALL ] ) for ( const dv of [ - dIn, - pad2 ] ) {

				xs2.push( g.x + ux * sv + lx * dv ); zs2.push( g.z + uz * sv + lz * dv );

			}

			const a0 = Math.max( 0, Math.floor( ( Math.min( ...xs2 ) - origin ) / texel ) ), a1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs2 ) - origin ) / texel ) );
			const b0 = Math.max( 0, Math.floor( ( Math.min( ...zs2 ) - origin ) / texel ) ), b1 = Math.min( res - 1, Math.ceil( ( Math.max( ...zs2 ) - origin ) / texel ) );
			// the square on it (Largo Doutor João Lourenço, OSM), already about level with it: level it too,
			// back from the corner wall's line
			const sq = largo && largo.pts;
			if ( sq ) this._fill( sq, ( k ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const sv = ( x - g.x ) * ux + ( z - g.z ) * uz, dv = - ( ( x - g.x ) * lx + ( z - g.z ) * lz );
				if ( sv >= T0.s0 + 1.3 && dv >= dIn ) heights[ k ] = T0.y - 0.05;

			} );
			for ( let j = b0; j <= b1; j ++ ) for ( let i = a0; i <= a1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const sv = ( x - g.x ) * ux + ( z - g.z ) * uz, dv = - ( ( x - g.x ) * lx + ( z - g.z ) * lz );
				if ( sv < T0.s0 + 1.0 || sv > T0.s1 + FALL || dv < dIn || dv > pad2 ) continue;
				if ( sq && pointInPolygon( x, z, sq ) ) continue; // (levelled above)
				// (rising from the walls' inner faces, so the 1 m texels don't spill it out in front of them:
				// a metre in from the corner wall, whose foot outside is far lower; Walls paves a level border
				// along them over the rest of the rise)
				const t = smoothstep( T0.s0 + 1.0, T0.s0 + 1.4, sv ) * smoothstep( dIn, dIn + 0.5, dv )
					* ( 1 - smoothstep( T0.s1, T0.s1 + FALL, sv ) ) * ( 1 - smoothstep( dOut, pad2, dv ) );
				const k = j * res + i;
				heights[ k ] = lerp( heights[ k ], T0.y - 0.05, t );

			}

		}

		// in front of the corner wall the verge: low, a little under the lane's edge and falling gently
		// away from it (photo references/...-muroescadariaportaeste), back to the ground east and north
		{

			const V0 = TERRACE.s0 - 7, V1 = TERRACE.s0 + 1.0, DV = HALF + TERRACE.depth + 1, FALL = 3; // (to under the terrace's border)
			const xs3 = [], zs3 = [];
			for ( const sv of [ V0 - FALL, V1 ] ) for ( const dv of [ - HALF, - ( DV + FALL ) ] ) {

				xs3.push( g.x + ux * sv + lx * dv ); zs3.push( g.z + uz * sv + lz * dv );

			}

			const a0 = Math.max( 0, Math.floor( ( Math.min( ...xs3 ) - origin ) / texel ) ), a1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs3 ) - origin ) / texel ) );
			const b0 = Math.max( 0, Math.floor( ( Math.min( ...zs3 ) - origin ) / texel ) ), b1 = Math.min( res - 1, Math.ceil( ( Math.max( ...zs3 ) - origin ) / texel ) );
			for ( let j = b0; j <= b1; j ++ ) for ( let i = a0; i <= a1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const sv = ( x - g.x ) * ux + ( z - g.z ) * uz, dv = - ( ( x - g.x ) * lx + ( z - g.z ) * lz );
				if ( sv < V0 - FALL || sv > V1 - 0.1 || dv < HALF + 0.3 || dv > DV + FALL ) continue;
				const t = smoothstep( V0 - FALL, V0, sv ) * ( 1 - smoothstep( DV, DV + FALL, dv ) ) * smoothstep( HALF + 0.3, HALF + 1.5, dv );
				const k = j * res + i;
				heights[ k ] = lerp( heights[ k ], surf( Math.min( sv, TERRACE.s0 ) ) - 0.05 - 0.06 * ( dv - HALF ), t );

			}

		}

		// the garden in front of the corner wall: from the planter's lane end a low wall runs along the lane
		// to the house, a gateway in it (marked on a screenshot); paved inside. GARDEN: s from the house's
		// face (s0) to the planter's front (s1), d from the wall's line (front) back (back)
		const PLANT0 = 2.6, PLANT_OUT = 1.3;
		const GARDEN = { front: HALF + PLANT0, back: HALF + TERRACE.depth - 3.4, s1: TERRACE.s0 - PLANT_OUT, s0: null, PLANT0, PLANT_OUT };
		for ( let sv = GARDEN.s1 - 0.5; sv > GARDEN.s1 - 16; sv -= 0.1 ) {

			const p = at( sv ), x = p.x - p.lx * ( GARDEN.front + 0.3 ), z = p.z - p.lz * ( GARDEN.front + 0.3 );
			if ( OSM.buildings.some( ( b ) => Math.abs( b.pts[ 0 ][ 0 ] - x ) < 40 && Math.abs( b.pts[ 0 ][ 1 ] - z ) < 40 && pointInPolygon( x, z, b.pts ) ) ) {

				GARDEN.s0 = sv + 0.05;
				break;

			}

		}

		if ( GARDEN.s0 === null ) GARDEN.s0 = GARDEN.s1 - 10;

		// outside, the way up to the gate (photo references/...-acessoportaeste): a cobbled lane from the foot of
		// the threshold's steps down east to the Chafariz Novo, a raised verge of earth and grass along its left
		// (north) side; paved
		const ACCESS = ( () => {

			const S = [ g.x + nx * ( FACE + 1.0 ), g.z + nz * ( FACE + 1.0 ) ], C = [ 104.8, 51.4 ];
			const len = Math.hypot( C[ 0 ] - S[ 0 ], C[ 1 ] - S[ 1 ] ), dir = [ ( C[ 0 ] - S[ 0 ] ) / len, ( C[ 1 ] - S[ 1 ] ) / len ], left = [ dir[ 1 ], - dir[ 0 ] ];
			const yS = yOut, yC = this.heightAt( ...C ), HALF2 = 2.4, VERGE = 1.6;
			// level a little at the steps' foot, then down (steeper in the middle)
			const y = ( t ) => lerp( yS, yC, smoothstep( 0, 1, clamp( ( t - 1.5 ) / ( len - 1.5 ), 0, 1 ) ) * 0.5 + 0.5 * clamp( ( t - 1.5 ) / ( len - 1.5 ), 0, 1 ) );
			// the verge's wall (photo references/...-img-4392): straight from the street lamp's corner to the corner of
			// Casa da Picva (marked on a screenshot), its top level, stepping down part way along; behind it a small
			// parking yard level with its higher part, then a garden bed under its lower part. u along it from P0,
			// v back from it (north, away from the lane)
			const P0 = [ 83.2, 46.55 ], P1 = [ 98.5, 46.15 ], WLen = Math.hypot( P1[ 0 ] - P0[ 0 ], P1[ 1 ] - P0[ 1 ] );
			const w = [ ( P1[ 0 ] - P0[ 0 ] ) / WLen, ( P1[ 1 ] - P0[ 1 ] ) / WLen ], n = [ w[ 1 ], - w[ 0 ] ];
			const tOf = ( P ) => ( P[ 0 ] - S[ 0 ] ) * dir[ 0 ] + ( P[ 1 ] - S[ 1 ] ) * dir[ 1 ];
			const point = ( u, v = 0 ) => [ P0[ 0 ] + w[ 0 ] * u + n[ 0 ] * v, P0[ 1 ] + w[ 1 ] * u + n[ 1 ] * v ];
			const ground = ( u ) => y( tOf( point( u, - 0.3 ) ) ) + 0.35;
			const uS = 0.4 * WLen, topA = ground( 0 ) + 1.15, topB = topA - 0.48;
			const WALL = { P0, P1, length: WLen, w, n, point, ground, uS, topA, topB, yard: topA - 1.45, bed: topB - 0.25, depth: 6, // (the yard about level with the street beside it: cars drive in)
				uv: ( x, z ) => [ ( x - P0[ 0 ] ) * w[ 0 ] + ( z - P0[ 1 ] ) * w[ 1 ], ( x - P0[ 0 ] ) * n[ 0 ] + ( z - P0[ 1 ] ) * n[ 1 ] ] };
			return { S, C, len, dir, left, y, HALF: HALF2, VERGE, WALL };

		} )();
		{

			const A = ACCESS, R = A.HALF + A.VERGE + A.WALL.depth + 0.5;
			this._stroke( [ A.S, A.C ], R, 0, ( k ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const t = ( x - A.S[ 0 ] ) * A.dir[ 0 ] + ( z - A.S[ 1 ] ) * A.dir[ 1 ], d = ( x - A.S[ 0 ] ) * A.left[ 0 ] + ( z - A.S[ 1 ] ) * A.left[ 1 ];
				if ( t < 0 || t > A.len ) return;
				const yl = A.y( t ), W = A.WALL, [ wu, wv ] = W.uv( x, z );
				if ( wu > 0.3 && wu < W.length - 0.2 && wv > 1.6 && wv < W.depth ) {

					// behind the wall: the yard, level, paved; the garden bed (from a little way back, so the 1 m
					// texels don't lift the verge in front of the wall; Walls covers the strip behind it)
					heights[ k ] = wu < W.uS ? W.yard : W.bed;
					if ( wu < W.uS ) {

						this.path[ k ] = 255;
						this.scarp[ k ] = 255;

					}

				} else if ( Math.abs( d ) <= A.HALF ) {

					heights[ k ] = yl;
					this.path[ k ] = 255;
					this.scarp[ k ] = 255;

				} else if ( d > 0 && d <= A.HALF + A.VERGE ) heights[ k ] = yl + 0.35 * smoothstep( A.HALF, A.HALF + 0.8, d );

				else {

					// back to the ground beyond (the verge's back on the left, the houses on the right)
					const e = d > 0 ? d - A.HALF - A.VERGE : - d - A.HALF;
					heights[ k ] = lerp( yl + ( d > 0 ? 0.35 : 0 ), heights[ k ], smoothstep( 0, 1.5, e ) );

				}

			} );

		}

		g.y = y1;
		// the lane's frame: s along it from the gate, d across (left +)
		const frame = ( x, z ) => [ ( x - g.x ) * ux + ( z - g.z ) * uz, ( x - g.x ) * lx + ( z - g.z ) * lz ];
		this.portaEste = { gate: g, at, surf, frame, largo, HALF, FACE, STEP2, yOut, OUT_RISE, y1, y2, SF, ST, N, RISE, TREAD, BED, bedY, BED_WALL_END, L_START, LTOP, TERRACE, GARDEN, ACCESS, length: L };

	}

	// Travessa do Beneficiado (BENEFICIADO): an even climb from the Calçada to the wall's end, paved; Walls lays
	// the steps' stone edges on it. this.beneficiado tells Walls where.
	_beneficiado() {

		const B = BENEFICIADO, { res, texel, origin, heights } = this;
		const L = Math.hypot( B.to[ 0 ] - B.from[ 0 ], B.to[ 1 ] - B.from[ 1 ] );
		const dir = [ ( B.to[ 0 ] - B.from[ 0 ] ) / L, ( B.to[ 1 ] - B.from[ 1 ] ) / L ];
		const y0 = this.heightAt( ...B.from ), y1 = this.heightAt( ...B.to );
		const y = ( t ) => lerp( y0, y1, clamp( t / L, 0, 1 ) );
		const HALF = 1.5;
		this._stroke( [ B.from, B.to ], HALF, 1.0, ( k, w ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const t = ( x - B.from[ 0 ] ) * dir[ 0 ] + ( z - B.from[ 1 ] ) * dir[ 1 ];
			heights[ k ] = lerp( heights[ k ], y( t ), w );
			if ( w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		} );
		this.beneficiado = { from: B.from, to: B.to, wall: B.wall, dir, length: L, y, HALF };

	}

	// Praça de Santa Maria (SANTA_MARIA_SQUARE): the LiDAR smears the retaining wall into a 3 m slope across
	// the square's west side; here the lower square is one level floor in the wall's U, the terrace behind the
	// west side level a man's height higher, easing up to the houses. this.santaMariaSquare tells Walls where.
	_santaMariaSquare() {

		const Q = SANTA_MARIA_SQUARE, W = Q.wall, { res, texel, origin, heights } = this;
		const F = this.heightAt( - 2, - 42 ), U = F + Q.terrace.rise;
		const low = [ ...W, [ Q.floor.x1, W[ 3 ][ 1 ] + 0.2 ], [ Q.floor.x1, W[ 0 ][ 1 ] + 0.2 ] ];
		// the west side's x at z
		const sideX = ( z ) => W[ 1 ][ 0 ] + ( W[ 2 ][ 0 ] - W[ 1 ][ 0 ] ) * ( z - W[ 1 ][ 1 ] ) / ( W[ 2 ][ 1 ] - W[ 1 ][ 1 ] );
		const TR = Q.terrace, zS = W[ 1 ][ 1 ], zN = W[ 2 ][ 1 ], UN = U + TR.north[ 1 ];
		// the terrace's level at z (Rua Direita climbing north)
		const Ut = ( z ) => lerp( U, UN, smoothstep( TR.north[ 0 ], zN, z ) );
		const i0 = Math.floor( ( TR.x1 - 1 - origin ) / texel ), i1 = Math.ceil( ( Q.floor.x1 + 1 - origin ) / texel );
		const j0 = Math.floor( ( TR.ends[ 2 ] - 1 - origin ) / texel ), j1 = Math.ceil( ( TR.ends[ 1 ] + 1 - origin ) / texel );
		// (targets first, from the untouched ground: the terrace eases onto it under the houses and past its ends)
		const out = [];
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, k = j * res + i;
			let dw = Infinity;
			for ( let s = 0; s < 3; s ++ ) dw = Math.min( dw, segmentDistance( x, z, W[ s ], W[ s + 1 ] )[ 0 ] );
			// across: level to the houses' fronts, easing onto the ground under them
			const across = smoothstep( TR.x0, TR.x1, x );
			if ( pointInPolygon( x, z, low ) ) {

				out.push( [ k, F, 1 - smoothstep( Q.floor.x0, Q.floor.x1, x ), true ] );

			} else if ( dw < 1.1 ) {

				// (under the wall and just behind it the floor's level too, so the ground's 1 m step from one
				// level to the other lies behind the wall, under the paving Walls lays there, not before it)
				out.push( [ k, F, 1, false ] );

			} else if ( z < zS - 0.3 && z > zN + 0.3 && x < sideX( z ) && x > TR.x1 - 1 ) {

				out.push( [ k, lerp( Ut( z ), heights[ k ], across ), 1, across < 0.5 ] ); // (paved, as the street it is)

			} else if ( x > TR.x1 - 1 && x < W[ 1 ][ 0 ] - 0.3 && z >= zS - 0.3 && z < TR.ends[ 1 ] ) {

				// Rua Direita on south from the terrace: its level from the corner's paving, then easing up the street
				const e = Math.max( across, smoothstep( TR.ends[ 0 ], TR.ends[ 1 ], z ) );
				out.push( [ k, lerp( U, heights[ k ], e ), 1, false ] );

			} else if ( x > TR.x1 - 1 && x < W[ 2 ][ 0 ] - 0.6 && z <= zN + 0.3 && z > TR.ends[ 2 ] ) {

				// and on north: from the north corner up into the street's ground
				const e = Math.max( across, smoothstep( zN - 2.4, TR.ends[ 2 ], z ) );
				out.push( [ k, lerp( UN, heights[ k ], e ), 1, false ] );

			}

		}

		for ( const [ k, y, w, paved ] of out ) {

			heights[ k ] = lerp( heights[ k ], y, w );
			if ( paved && w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		}

		// the lane down from the square's south-west corner past the Museu Municipal: setts from the wall to the
		// museum's foot (photo references/...-1411-...), not just OSM's width
		this._stroke( [ [ - 13.5, - 28.2 ], [ 1.6, - 25.8 ], [ 12.2, - 24.1 ] ], 3.4, 0.6, ( k, t ) => {

			if ( t < 0.5 ) return;
			this.path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );
		this.santaMariaSquare = { ...Q, F, U, UN, Ut, sideX };

	}

	// the steps down from Praça de Santa Maria (SANTA_MARIA_STEPS): one even fall, steeper than the ground's
	// (the photos: the alley drops near three metres to the corner, the terrace wall four high there), paved;
	// Walls lays the steps' stone edges on it
	// and builds its walls. this.santaMariaSteps tells Walls where.
	_santaMariaSteps() {

		const S = SANTA_MARIA_STEPS, { res, texel, origin, heights } = this;
		const L = Math.hypot( S.to[ 0 ] - S.from[ 0 ], S.to[ 1 ] - S.from[ 1 ] );
		const dir = [ ( S.to[ 0 ] - S.from[ 0 ] ) / L, ( S.to[ 1 ] - S.from[ 1 ] ) / L ];
		// (down to the corner at its foot: one level landing there with the ramp's top and the passage, from a
		// couple of metres before the alley's end)
		const y0 = this.heightAt( ...S.from ), y1 = y0 - 2.4, LF = L - 2.2;
		const y = ( t ) => lerp( y0, y1, clamp( t / LF, 0, 1 ) );
		const HALF = 2.2;
		// (the ground before any of it: the Largo's, at the ramp's foot and the stair's, and the stair's top)
		const R = S.ramp, ST = S.stair, xm = ( ST.x0 + ST.x1 ) / 2;
		const yFoot = this.heightAt( xm, - 0.6 ), yT = this.heightAt( xm, ST.zt - 0.7 ), yR1 = yFoot + 0.15; // (the ramp down to the Largo's level)
		this._stroke( [ S.from, S.to ], HALF, 1.0, ( k, w ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const t = ( x - S.from[ 0 ] ) * dir[ 0 ] + ( z - S.from[ 1 ] ) * dir[ 1 ];
			heights[ k ] = lerp( heights[ k ], y( t ), w );
			if ( w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		} );
		// the ramp down to the Largo: one even fall from the alley's foot, paved; Walls lays its steps' edges
		const RL = Math.hypot( R.to[ 0 ] - R.from[ 0 ], R.to[ 1 ] - R.from[ 1 ] ), rdir = [ ( R.to[ 0 ] - R.from[ 0 ] ) / RL, ( R.to[ 1 ] - R.from[ 1 ] ) / RL ];
		const rampY = ( t ) => lerp( y1, yR1, clamp( t / RL, 0, 1 ) );
		this._stroke( [ R.from, R.to ], R.HALF, 1.0, ( k, w ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const t = ( x - R.from[ 0 ] ) * rdir[ 0 ] + ( z - R.from[ 1 ] ) * rdir[ 1 ];
			heights[ k ] = lerp( heights[ k ], rampY( t ), w );
			if ( w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		} );

		// the stair: Walls builds its steps; the ground under them kept a little below their line (here it
		// bulges over it)
		// (two flights: up to the passage, level with the ramp beside it, and on from it to the top)
		const LD = S.landing, zm = ( LD.z0 + LD.z1 ) / 2; // (the ramp runs north, so its t is z less its start's)
		// (the passage behind the cross and the stair's landing: four steps up from the corner, level with the top of
		// the cross's block, photo -1045-)
		const yL = y1 + 0.68;
		// (the stair's foot: some ten steps under the landing; the Largo climbs to it, the Calçada's fall below)
		const yB = yL - 1.85;
		const stairY = ( z ) => z >= LD.z0 ? lerp( yB, yL, clamp( ( ST.zb - z ) / ( ST.zb - LD.z0 ), 0, 1 ) )
			: z >= LD.zL ? yL : lerp( yL, yT, clamp( ( LD.zL - z ) / ( LD.zL - ST.zt ), 0, 1 ) );
		const i0 = Math.floor( ( ST.x0 - 1 - origin ) / texel ), i1 = Math.ceil( ( ST.x1 + 1 - origin ) / texel );
		const j0 = Math.floor( ( ST.zt - origin ) / texel ), j1 = Math.ceil( ( ST.zb + 1 - origin ) / texel );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const z = origin + ( j + 0.5 ) * texel, k = j * res + i;
			heights[ k ] = Math.min( heights[ k ], stairY( z ) - 0.15 );

		}

		// the corner: the alley's foot, the ramp's top and the passage across to the stair, one level landing from
		// the garden's wall to the stair and from the terrace's wall to the ramp's start (eased onto the ramp)
		{

			const xa = S.north[ 1 ][ 0 ] - 0.8, xb = ST.x1, za = S.south[ 1 ][ 1 ] - 0.6, F = 0.8;
			const pi0 = Math.floor( ( xa - origin ) / texel ), pi1 = Math.ceil( ( xb - origin ) / texel );
			const pj0 = Math.floor( ( za - origin ) / texel ), pj1 = Math.ceil( ( LD.z0 + F - origin ) / texel );
			for ( let j = pj0; j <= pj1; j ++ ) for ( let i = pi0; i <= pi1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, k = j * res + i;
				const d = Math.max( 0, z - LD.z0 );
				if ( d >= F ) continue;
				const w = 1 - smoothstep( 0, F, d );
				// (the corner at y1; the steps up east to the passage, LD.x0 less STEPS_RUN to LD.x0; the passage
				// and the stair's landing at yL, the steps' ground kept under them)
				const up = clamp( ( x - ( LD.x0 - LD.run ) ) / LD.run, 0, 1 ), yy = lerp( y1, yL, up ) - ( up > 0 && up < 1 ? 0.15 : 0.02 );
				heights[ k ] = lerp( heights[ k ], x > ST.x0 - 0.3 ? Math.min( heights[ k ], yL - 0.1 ) : d > 0 ? y1 - 0.02 : yy, w ); // (north of it, the ramp's top: the corner's level)

			}

		}

		// the café's terrace behind the south wall: no walls round it on the Largo's side, its ground level with the
		// Largo's (photos references/...-1411-..., -2021-), the wall over the alley standing as a parapet over it; a
		// row of slabs along the wall's foot (Walls lays it a touch under the ground, so it shows only in the ground's
		// dip right behind the wall); level back DEEP m,
		// then easing into the Largo's ground; not touched a metre from the wall (changed there it would bank out over
		// the wall's foot in the alley), nor east past the terrace, where the stair runs
		const top = y0 + 1.5, DEEP = 9.5, STRIP = 2.2, cafe = this.heightAt( 18.5, - 24 );
		{

			const [ sA, sB ] = S.south, zl = ( x ) => sA[ 1 ] + ( sB[ 1 ] - sA[ 1 ] ) * ( x - sA[ 0 ] ) / ( sB[ 0 ] - sA[ 0 ] );
			const xe = sB[ 0 ] - 0.3;
			const ti0 = Math.floor( ( sA[ 0 ] - 3 - origin ) / texel ), ti1 = Math.ceil( ( xe - origin ) / texel );
			const tj0 = Math.floor( ( Math.min( sA[ 1 ], sB[ 1 ] ) - DEEP - 3 - origin ) / texel ), tj1 = Math.ceil( ( Math.max( sA[ 1 ], sB[ 1 ] ) - origin ) / texel );
			for ( let j = tj0; j <= tj1; j ++ ) for ( let i = ti0; i <= ti1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, k = zl( x ) - z, idx = j * res + i;
				if ( k < 1.0 || k > DEEP + 2.5 || x > xe ) continue;
				const lw = 1 - smoothstep( 0, 2.5, sA[ 0 ] - x );
				const y = lerp( cafe, heights[ idx ], smoothstep( DEEP, DEEP + 2.5, k ) );
				heights[ idx ] = lerp( heights[ idx ], y, lw );
				if ( lw > 0.5 ) {

					this.path[ idx ] = 255;
					this.scarp[ idx ] = 255;

				}

			}

		}

		// the way up from the alley's top to the Largo, between the museum and the terrace's west wall: one gentle
		// slope from the alley's edge to the Largo's level, not the short steep rise left where the two levels met
		{

			const zA = - 12.8, zB = - 20.2, xs = [], ya = [], yb = [];
			const ri0 = Math.floor( ( 8.5 - origin ) / texel ), ri1 = Math.floor( ( 13.0 - origin ) / texel - 0.5 ); // (not past the wall's line: the terrace is behind it)
			for ( let i = ri0; i <= ri1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel;
				xs.push( i );
				ya.push( this.heightAt( x, zA ) );
				yb.push( this.heightAt( x, zB ) );

			}

			const rj0 = Math.ceil( ( zB - origin ) / texel - 0.5 ), rj1 = Math.floor( ( zA - origin ) / texel - 0.5 );
			for ( let j = rj0; j <= rj1; j ++ ) {

				const z = origin + ( j + 0.5 ) * texel, t = ( z - zA ) / ( zB - zA );
				xs.forEach( ( i, n ) => {

					heights[ j * res + i ] = lerp( ya[ n ], yb[ n ], t );
					this.path[ j * res + i ] = 255;
					this.scarp[ j * res + i ] = 255;

				} );

			}

		}

		// the lane from the Largo north under the arch beside the house-tower (Rua Padre António Almeida; photo
		// references/...-1912-3408fb6f-...): one even climb right across to the walls each side, the walled garden's
		// bank cut back behind its wall
		// (Walls builds it along S.lane.wall)
		const LN = S.lane, lc = [ 0 ];
		for ( let i = 1; i < LN.pts.length; i ++ ) lc.push( lc[ i - 1 ] + Math.hypot( LN.pts[ i ][ 0 ] - LN.pts[ i - 1 ][ 0 ], LN.pts[ i ][ 1 ] - LN.pts[ i - 1 ][ 1 ] ) );
		// (it starts at the Largo's own level, on the even fall from the stair's foot to the tower's front, so the
		// two streets meet in one smooth slope and the lane climbs steadily from there to the arch)
		const ylPre = this.heightAt( ...LN.pts[ 0 ] ), yl1 = this.heightAt( ...LN.pts[ LN.pts.length - 1 ] ), LL = lc[ lc.length - 1 ];
		const yl0 = lerp( yB, ylPre - 0.05, clamp( ( LN.pts[ 0 ][ 1 ] - ( ST.zb + 0.5 ) ) / ( 8.1 - ( ST.zb + 0.5 ) ), 0, 1 ) );
		// (the lane's level at the nearest point of its line)
		const laneY = ( x, z ) => {

			let best = Infinity, y = yl0;
			for ( let i = 0; i + 1 < LN.pts.length; i ++ ) {

				const [ d, t ] = segmentDistance( x, z, LN.pts[ i ], LN.pts[ i + 1 ] );
				if ( d < best ) {

					best = d;
					y = lerp( yl0, yl1, ( lc[ i ] + t * ( lc[ i + 1 ] - lc[ i ] ) ) / lc[ lc.length - 1 ] );

				}

			}

			return y;

		};
		for ( let i = 0; i + 1 < LN.pts.length; i ++ ) {

			const a = LN.pts[ i ], c = LN.pts[ i + 1 ];
			this._stroke( [ a, c ], LN.HALF, 0.7, ( k, w ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const [ , t ] = segmentDistance( x, z, a, c );
				const yy = lerp( yl0, yl1, ( lc[ i ] + t * ( lc[ i + 1 ] - lc[ i ] ) ) / LL );
				heights[ k ] = lerp( heights[ k ], yy, w );
				if ( w > 0.5 ) this.path[ k ] = 255;

			} );

		}

		let calRef = null; // (the Calçada's level at the nearest point of its line)
		// the Calçada da Misericórdia from the stair's foot down across the Largo and past the church's front: one
		// even, steep fall
		// (the photos); then the Largo between it and the lane smoothed, so no humps are left between the strokes
		{

			const C = [ [ ( ST.x0 + ST.x1 ) / 2, ST.zb + 0.5 ], [ 27.3, - 0.6 ], [ 28.0, 8.1 ], [ 28.2, 10.6 ], [ 29.8, 21.5 ] ], cc = [ 0 ]; // (clear of the tower's forecourt)
			for ( let i = 1; i < C.length; i ++ ) cc.push( cc[ i - 1 ] + Math.hypot( C[ i ][ 0 ] - C[ i - 1 ][ 0 ], C[ i ][ 1 ] - C[ i - 1 ][ 1 ] ) );
			const yc0 = yB - 0.02, yc1 = this.heightAt( ...C[ C.length - 1 ] ), CL = cc[ cc.length - 1 ];
			// (gently down across the Largo to the house-tower's front, about the lane's level there; the steep fall
			// only from there on, past the tower: photo -1750-)
			const yK = ylPre - 0.05, calY = ( s ) => s <= cc[ 2 ] ? lerp( yc0, yK, s / cc[ 2 ] ) : lerp( yK, yc1, ( s - cc[ 2 ] ) / ( CL - cc[ 2 ] ) );
			for ( let i = 0; i + 1 < C.length; i ++ ) {

				const a = C[ i ], c = C[ i + 1 ];
				this._stroke( [ a, c ], 2.2, 1.6, ( k, w ) => {

					const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
					const [ , t ] = segmentDistance( x, z, a, c );
					heights[ k ] = lerp( heights[ k ], calY( cc[ i ] + t * ( cc[ i + 1 ] - cc[ i ] ) ), w );
					if ( w > 0.5 ) this.path[ k ] = 255;

				} );

			}

			// the garden's wall (the ramp's, then the lane's): on its street side the ground is the streets', not the
			// garden's bank. Each texel there no higher than the nearest street's line (the ramp, the lane, the
			// Calçada), then the Largo smoothed on that side only, so the garden's height doesn't bleed through
			const GW = [ S.north[ 1 ], ...LN.wall ];
			const east = ( x, z ) => {

				let best = Infinity, side = 0;
				for ( let i = 0; i + 1 < GW.length; i ++ ) {

					const [ d, t ] = segmentDistance( x, z, GW[ i ], GW[ i + 1 ] );
					if ( d < best ) {

						best = d;
						const a = GW[ i ], b = GW[ i + 1 ];
						side = ( b[ 0 ] - a[ 0 ] ) * ( z - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( x - a[ 0 ] ) < 0 ? 1 : - 1;

					}

				}

				return side * best; // (metres east of the wall's face; negative in the garden)

			};
			const lines = [
				[ [ R.from, R.to ], ( i, t ) => rampY( t * RL ) ],
				...LN.pts.slice( 0, - 1 ).map( ( a, i ) => [ [ a, LN.pts[ i + 1 ] ], ( k, t ) => lerp( yl0, yl1, ( lc[ i ] + t * ( lc[ i + 1 ] - lc[ i ] ) ) / LL ) ] ),
				...C.slice( 0, - 1 ).map( ( a, i ) => [ [ a, C[ i + 1 ] ], ( k, t ) => calY( cc[ i ] + t * ( cc[ i + 1 ] - cc[ i ] ) ) ] ),
			];
			calRef = ( x, z ) => {

				let best = Infinity, y = 0;
				for ( const [ [ a, b ], f ] of lines.slice( - ( C.length - 1 ) ) ) {

					const [ d, t ] = segmentDistance( x, z, a, b );
					if ( d < best ) {

						best = d;
						y = f( 0, t );

					}

				}

				return y;

			};
			const nLane = LN.pts.length - 1;
			let nearLane = false; // (set by streetY: whether the nearest street is the lane to the arch)
			const streetY = ( x, z ) => {

				let best = Infinity, y = 0;
				lines.forEach( ( [ [ a, b ], f ], li ) => {

					const [ d, t ] = segmentDistance( x, z, a, b );
					if ( d < best ) {

						best = d;
						y = f( 0, t );
						nearLane = li >= 1 && li <= nLane;

					}

				} );

				return y;

			};
			const i0 = Math.floor( ( 15.5 - origin ) / texel ), i1 = Math.ceil( ( 31 - origin ) / texel );
			const j0 = Math.floor( ( - 3.5 - origin ) / texel ), j1 = Math.ceil( ( 21 - origin ) / texel );
			const w = i1 - i0 + 1, street = new Uint8Array( w * ( j1 - j0 + 1 ) ), tmp = new Float32Array( street.length );
			for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, e = east( x, z );
				// (the Largo and the streets: east of the wall, not on the stair or the ramp above its foot)
				const onStair = x > ST.x0 - 0.6 && z < ST.zb + 0.3, onRamp = z < R.to[ 1 ] - 0.5 && x < ST.x0 - 0.6;
				if ( e < - 1.6 || onStair || onRamp ) continue;
				// (the texels just behind the wall's face too, inside its body, or the garden's slope would still
				// lean out over its foot from them)
				const k = j * res + i, ys = streetY( x, z );
				if ( nearLane && e < 4 ) {

					// the lane to the arch: level across from wall to wall, only its even climb along it
					heights[ k ] = ys;
					continue;

				}

				if ( e < - 0.9 ) continue;
				if ( e < 4 ) heights[ k ] = Math.min( heights[ k ], ys + 0.05 );
				if ( e >= 0.3 ) street[ ( j - j0 ) * w + i - i0 ] = 1;

			}

			for ( let pass = 0; pass < 3; pass ++ ) {

				for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

					const q = ( j - j0 ) * w + i - i0;
					if ( ! street[ q ] ) continue;
					let sum = 0, n = 0;
					for ( let dj = - 1; dj <= 1; dj ++ ) for ( let di = - 1; di <= 1; di ++ ) {

						const jj = j + dj, ii = i + di;
						if ( jj < j0 || jj > j1 || ii < i0 || ii > i1 || ! street[ ( jj - j0 ) * w + ii - i0 ] ) continue;
						sum += heights[ jj * res + ii ];
						n ++;

					}

					tmp[ q ] = sum / n;

				}

				for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

					const q = ( j - j0 ) * w + i - i0;
					if ( street[ q ] ) heights[ j * res + i ] = tmp[ q ];

				}

			}

		}

		// the little Largo before the house-tower (photo references/...-1750-..., and the outline drawn on the map):
		// a wedge between the lane to the arch and the Calçada, the tower's front its wide end; the Calçada's own
		// ground carried on over it (only the paving differs: Walls lays its slabs), the lane standing a little over
		// it along its west side (Walls' low wall there)
		const FC = S.forecourt, P4 = FC.poly;
		{

			let x0 = Infinity, x1 = - Infinity, z0 = Infinity, z1 = - Infinity;
			for ( const [ x, z ] of P4 ) {

				x0 = Math.min( x0, x ); x1 = Math.max( x1, x ); z0 = Math.min( z0, z ); z1 = Math.max( z1, z );

			}

			// the plane y = pa x + pb z + pc through ( P4[ 1 ], P4[ 2 ], P4[ 3 ] ) at the Calçada's level there
			const Q = [ P4[ 1 ], P4[ 2 ], P4[ 3 ] ].map( ( [ x, z ] ) => [ x, z, calRef( x, z ) ] );
			const ux = Q[ 1 ][ 0 ] - Q[ 0 ][ 0 ], uz = Q[ 1 ][ 1 ] - Q[ 0 ][ 1 ], uy = Q[ 1 ][ 2 ] - Q[ 0 ][ 2 ];
			const vx = Q[ 2 ][ 0 ] - Q[ 0 ][ 0 ], vz = Q[ 2 ][ 1 ] - Q[ 0 ][ 1 ], vy = Q[ 2 ][ 2 ] - Q[ 0 ][ 2 ];
			const det = ux * vz - uz * vx, pa = ( uy * vz - uz * vy ) / det, pb = ( ux * vy - uy * vx ) / det, pc = Q[ 0 ][ 2 ] - pa * Q[ 0 ][ 0 ] - pb * Q[ 0 ][ 1 ];
			for ( let j = Math.floor( ( z0 - 2 - origin ) / texel ); j <= Math.ceil( ( z1 + 2 - origin ) / texel ); j ++ ) for ( let i = Math.floor( ( x0 - 2 - origin ) / texel ); i <= Math.ceil( ( x1 + 2 - origin ) / texel ); i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, k = j * res + i;
				// (one even slope: the plane through the Calçada's level at the tower's east corner and the tip's two
				// corners; eased into the ground round it over a metre and a half, not across the lane's wall)
				const yPl = pa * x + pb * z + pc;
				if ( pointInPolygon( x, z, P4 ) ) {

					heights[ k ] = yPl;
					continue;

				}

				// (under its low wall, along the lane and across the tip, and a little past it, still the plane, so the
				// floor stays flat right up to the wall; on the open side to the Calçada, eased into it)
				const dWall = Math.min( segmentDistance( x, z, P4[ 0 ], P4[ 3 ] )[ 0 ], segmentDistance( x, z, P4[ 3 ], P4[ 2 ] )[ 0 ] );
				const dOpen = segmentDistance( x, z, P4[ 1 ], P4[ 2 ] )[ 0 ];
				const laneSide = ( P4[ 3 ][ 0 ] - P4[ 0 ][ 0 ] ) * ( z - P4[ 0 ][ 1 ] ) - ( P4[ 3 ][ 1 ] - P4[ 0 ][ 1 ] ) * ( x - P4[ 0 ][ 0 ] ) < 0 && z > P4[ 3 ][ 1 ] - 0.5;
				// (on the lane's side, just past the wall, still the Largo's plane, so its floor stays flat to the wall:
				// Walls paves the lane over the step there, LANE_APRON wide)
				if ( laneSide ) {

					if ( segmentDistance( x, z, P4[ 0 ], P4[ 3 ] )[ 0 ] < 0.7 ) heights[ k ] = Math.min( heights[ k ], yPl );
					continue;

				}

				if ( dWall < 0.9 ) heights[ k ] = yPl;
				else if ( dOpen < 1.5 && dOpen < dWall ) heights[ k ] = lerp( yPl, heights[ k ], smoothstep( 0, 1.5, dOpen ) );

			}

		}

		this.santaMariaSteps = { from: S.from, to: S.to, north: S.north, south: S.south, dir, length: L, y, HALF, top, DEEP, STRIP, cafe, lane: LN, forecourt: FC, laneY,
			ramp: { ...R, dir: rdir, length: RL, y: rampY }, cross: S.cross, stair: { ...ST, yB, yT, y: stairY }, landing: { ...LD, y: yL } };

	}

	// the Calçada da Misericórdia (MISERICORDIA): an even climb, paved. this.misericordia tells Walls where.
	_misericordia() {

		const M = MISERICORDIA, { res, texel, origin, heights } = this;
		const L = Math.hypot( M.to[ 0 ] - M.from[ 0 ], M.to[ 1 ] - M.from[ 1 ] );
		const dir = [ ( M.to[ 0 ] - M.from[ 0 ] ) / L, ( M.to[ 1 ] - M.from[ 1 ] ) / L ];
		const y0 = this.heightAt( ...M.from ), y1 = this.heightAt( ...M.to );
		const y = ( t ) => lerp( y0, y1, clamp( t / L, 0, 1 ) );
		this._stroke( [ M.from, M.to ], 1.8, 1.2, ( k, w ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const t = ( x - M.from[ 0 ] ) * dir[ 0 ] + ( z - M.from[ 1 ] ) * dir[ 1 ];
			heights[ k ] = lerp( heights[ k ], y( t ), w );
			if ( w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		} );
		// the house's corner, where Town puts it (it pushes footprint corners 1.5 m back from a lane's centre
		// line), and its faces from there: up the street, and along Travessa do Poço's line
		const [ dc, tc ] = segmentDistance( M.corner[ 0 ], M.corner[ 1 ], M.from, M.to );
		const foot = [ M.from[ 0 ] + ( M.to[ 0 ] - M.from[ 0 ] ) * tc, M.from[ 1 ] + ( M.to[ 1 ] - M.from[ 1 ] ) * tc ];
		const corner = dc >= 1.5 ? M.corner : [ foot[ 0 ] + ( M.corner[ 0 ] - foot[ 0 ] ) / dc * 1.5, foot[ 1 ] + ( M.corner[ 1 ] - foot[ 1 ] ) / dc * 1.5 ];
		const f = ( P ) => {

			const l = Math.hypot( P[ 0 ] - corner[ 0 ], P[ 1 ] - corner[ 1 ] );
			return [ ( P[ 0 ] - corner[ 0 ] ) / l, ( P[ 1 ] - corner[ 1 ] ) / l ];

		};
		this.misericordia = { from: M.from, to: M.to, wall: M.wall, corner, cornerFaces: [ f( [ 32.1, 20.2 ] ), f( [ 48.7, 35.8 ] ) ], dir, length: L, y };

	}

	// the Travessa Arco da Cadeia's ground under its steps (Walls builds them on it): level across the lane at
	// its middle's height, a little under it, so the treads lie over it from side to side; and under the arch
	// a flight of stone steps up from its east face (photo references/...-1357-471bd24d-...), level from its top
	// to the west face: the ground under it brought down below them. this.cadeia tells Walls their levels
	_cadeiaLane() {

		const C = cadeiaLane();
		if ( ! C ) return;
		const { res, texel, origin, heights } = this;
		const N = Math.ceil( C.dEnd / 0.5 ), prof = [];
		for ( let i = 0; i <= N; i ++ ) prof.push( this.heightAt( ...C.at( C.dEnd * i / N, C.mid ) ) );
		const yE = this.heightAt( ...C.at( C.dEast, 0 ) ), yW = this.heightAt( ...C.at( 0, 0 ) );
		const F = { yE, yW, N: 10, tread: 0.42, d0: C.dEast + 0.6 };
		F.rise = ( yW - yE ) / F.N;
		this.cadeia = F;
		const pos = ( k ) => [ origin + ( k % res + 0.5 ) * texel, origin + ( Math.floor( k / res ) + 0.5 ) * texel ];
		const along = ( x, z ) => ( x - C.o[ 0 ] ) * C.u[ 0 ] + ( z - C.o[ 1 ] ) * C.u[ 1 ];
		const half = ( C.a1 - C.a0 ) / 2, mid = ( C.a0 + C.a1 ) / 2;
		this._stroke( [ C.at( 0, mid ), C.at( C.dEnd, mid ) ], half, 1.0, ( k, t ) => {

			const d = along( ...pos( k ) ), f = clamp( d / C.dEnd, 0, 1 ) * N, i = Math.min( N - 1, Math.floor( f ) );
			const y = lerp( prof[ i ], prof[ i + 1 ], f - i ) - 0.08;
			if ( heights[ k ] > y ) heights[ k ] = lerp( heights[ k ], y, t );

		} );
		// (under the cobbles falling between the arches: the night photo from under the west arch,
		// references/...-dentrodoarcodacadeia, shows no steps there)
		F.slope = ( d ) => yE + ( yW - yE ) * clamp( ( d - C.dEast ) / - C.dEast, 0, 1 );
		// (on the right as far as the bar's side stands back, Town's court.right)
		this._stroke( [ C.at( C.dEast - 0.3, 0.5 ), C.at( - 0.3, 0.5 ) ], C.half + 0.6, 0.8, ( k, t ) => {

			const d = along( ...pos( k ) ), y = F.slope( d ) - 0.15;
			if ( heights[ k ] > y ) heights[ k ] = lerp( heights[ k ], y, t );

		} );
		// the treads up the lane from the arch (Walls lays them): their levels, from its middle's ground, each tilted
		// up from a low riser at its kerb; the Travessa de Santa Maria's steps go on from the last
		const ground = ( d ) => this.heightAt( ...C.at( d, C.mid ) ) + 0.08, LS = C.dEnd / 7, steps = [];
		let back = yW + 0.03;
		for ( let i = 0; i < 7; i ++ ) {

			const f = i * LS, b = f + LS, yf = back + 0.13, yb = Math.max( yf, ground( b ) + 0.03 );
			steps.push( { f, b, yf, yb } );
			back = yb;

		}

		F.steps = steps;

	}

	// the Travessa de Santa Maria's first stretch (santaMariaTravessa): its steps' levels from its middle's ground,
	// each tread tilted up from a riser at its kerb to its back; the ground under them brought down below them, as
	// far as the low wall on the left. this.smTravessa tells Walls and Town the steps
	_santaMariaTravessa() {

		const S = santaMariaTravessa();
		if ( ! S ) return;
		const { res, texel, origin, heights } = this;
		const prof = ( d ) => this.heightAt( ...S.at( d, 0 ) );
		const LEN = ( S.d1 - S.d0 ) / S.N, steps = [];
		// (from the Travessa Arco da Cadeia's last tread, one riser up at the bend's diagonal kerb)
		const foot = this.cadeia?.steps ? this.cadeia.steps.at( - 1 ).yb : prof( S.d0 ) + 0.03;
		let back = foot;
		for ( let i = 0; i < S.N; i ++ ) {

			const d0 = S.d0 + LEN * i, d1 = d0 + LEN, yf = back + S.rise, yb = Math.max( yf, prof( d1 ) + 0.03 );
			steps.push( { d0, d1, yf, yb } );
			back = yb;

		}

		// (the patio level with the street where the wall beside it ends, flush with its top there; the alley
		// starting from the street's level by its mouth, higher)
		const dpW = S.patio.dWall + S.skew * S.aW( S.patio.dWall ), stW = steps.find( ( q ) => dpW >= q.d0 && dpW < q.d1 ) || steps[ 0 ];
		this.smTravessa = { steps, foot, patio: stW.yf - 0.04, alleyFoot: steps[ 4 ].yb + 0.04 };
		// the Travessa de Santa Maria's first tread, above the bend's diagonal kerb (photo references/...-1619-
		// 8d8021fc-..., from the bend): wide at the wall's side, it falls evenly along the wall from its back kerb
		// (dp1, its back's level) down to a small court near a metre under the patio before the high corner at
		// the wall's far end (yL: the Travessa Arco da Cadeia's last tread's level; photo -1541-), easing into it.
		// The diagonal kerb a step (step) over the bend's tread all along. at( x, z ): its height there
		const PK = { dp1: steps[ 0 ].d1, yB: steps[ 0 ].yb, yL: this.cadeia?.steps ? this.cadeia.steps.at( - 1 ).yf : stW.yf - 0.91, dpL: - 3.4, step: 0.15 };
		PK.kerb = ( x, z ) => smoothstep( 0, 0.4, S.edge.dist( x, z ) ); // (how much of the step the diagonal makes: all of it in from the steps' outer edge, none at it)
		// it climbs round the corner of the house on the right as a curve, fanned like a turning stair's treads: its
		// level by the angle round O (on the back kerb's line at that corner), from the court's floor at phi0 up to
		// the back kerb's line (phi1), so steep by the corner and easier on the outside
		const O = S.atP( PK.dp1, S.aR - 0.3 ), phi1 = Math.atan2( 1, S.skew ), phi0 = 0.3;
		PK.at = ( x, z ) => {

			const vd = ( x - O[ 0 ] ) * S.u[ 0 ] + ( z - O[ 1 ] ) * S.u[ 1 ], va = ( x - O[ 0 ] ) * S.n[ 0 ] + ( z - O[ 1 ] ) * S.n[ 1 ];
			const t = smoothstep( phi0, phi1, Math.atan2( va, - vd ) ), lin = PK.yL + ( PK.yB - PK.yL ) * ( vd > 0 && va < 0 ? 1 : t ), k = 0.25;
			return ( lin + PK.yL + Math.sqrt( ( lin - PK.yL ) ** 2 + k * k ) ) / 2; // (a smooth max with the court's floor)

		};
		this.smTravessa.pocket = PK;
		const level = ( dp ) => {

			const st = steps.find( ( q ) => dp >= q.d0 && dp < q.d1 );
			return st ? st.yf : null;

		};
		this._stroke( [ S.at( S.d0 - 6.5, - 0.2 ), S.at( S.d1 + 1, - 0.2 ) ], 3.2, 0.8, ( k, t ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ];
			if ( a > S.aW( d ) + 0.9 ) return; // (the raised side keeps its ground past the wall's thickness)
			// (above the bend's diagonal kerb the first tread reaches down to it; below it the Travessa Arco da
			// Cadeia's last, at the foot's level, down to the planter at the wall's far end)
			const dp = d + S.skew * a, up = S.kink.side( x, z ) > 0, y = up && dp < steps[ 0 ].d1 ? steps[ 0 ].yf : level( dp );
			if ( up && y !== null && heights[ k ] > y - 0.1 ) heights[ k ] = lerp( heights[ k ], y - 0.1, t );
			// (only down: below the kerb the Travessa Arco da Cadeia's treads are lower still)
			if ( ! up && dp < S.d0 + 3 && dp > S.d0 - 7.5 && heights[ k ] > this.smTravessa.foot - 0.1 ) heights[ k ] = lerp( heights[ k ], this.smTravessa.foot - 0.1, t * smoothstep( S.d0 - 7.5, S.d0 - 6, dp ) );

		} );
		// the patio: level from just behind the wall's face (the wall is a metre thick: the ground's step to it stays
		// inside) back under the houses round it, eased off a little past its ends and its back
		{

			const P = S.patio, y = this.smTravessa.patio - 0.03, F = 0.8;
			const xs = [ S.at( P.d0 - F, 0 ), S.at( P.d1 + F, 0 ), S.at( P.d0 - F, P.a1 + F ), S.at( P.d1 + F, P.a1 + F ) ];
			const i0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 0 ] ) ) - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 0 ] ) ) - origin ) / texel ) );
			const j0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 1 ] ) ) - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 1 ] ) ) - origin ) / texel ) );
			for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ];
				// (behind the wall's thickness; past its end, right up to the steps' ends)
				if ( a < S.aW( d ) + ( d > P.dWall + 0.5 ? 0.3 : 0.9 ) ) continue;
				const out = Math.max( P.d0 - d, d - P.d1, a - P.a1, 0 );
				if ( out > F ) continue;
				const k = j * res + i;
				heights[ k ] = lerp( heights[ k ], y, 1 - smoothstep( 0, F, out ) );

			}

		}
		// behind the wall round the patio the ground at the square's level (where the alley comes out on it),
		// rising on to the slope's own where that is higher; the step down to the patio's level under and just
		// behind the wall, where Walls lays a strip of setts at the square's level over it
		{

			const Al = S.alley, top = this.heightAt( ...S.at( Al.base[ 0 ] + Al.w[ 0 ] * ( Al.len + 0.8 ), Al.base[ 1 ] + Al.w[ 1 ] * ( Al.len + 0.8 ) ) );
			const behind = ( d, a ) => {

				// (past the wall's back: beyond the far end's, or the back's and clear of the alley and its wall)
				const q = ( d - Al.base[ 0 ] ) * Al.l[ 0 ] + ( a - Al.base[ 1 ] ) * Al.l[ 1 ];
				return ( d < - 7.6 && a > 2.3 ) || ( a > 8.0 && q > Al.W / 2 + 0.6 );

			};
			const F = 1.5, xs = [ S.at( - 12.5, 1 ), S.at( 7, 1 ), S.at( - 12.5, 12.5 ), S.at( 7, 12.5 ) ];
			const i0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 0 ] ) ) - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 0 ] ) ) - origin ) / texel ) );
			const j0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 1 ] ) ) - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 1 ] ) ) - origin ) / texel ) );
			for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ];
				if ( ! behind( d, a ) ) continue;
				const out = Math.max( - 11 - d, a - 11, 0 );
				if ( out > F ) continue;
				const k = j * res + i;
				heights[ k ] = Math.max( heights[ k ], lerp( heights[ k ], top, 1 - smoothstep( 0, F, out ) ) );
				// (and right behind the wall at the square's level exactly, where the slope was higher too)
				const near = Math.min( a > 8.0 ? a - 7.2 : 99, d < - 7.6 ? - 6.6 - d : 99 );
				heights[ k ] = lerp( heights[ k ], top, 1 - smoothstep( 2.5, 5, near ) );

			}

			this.smTravessa.square = top;

		}

		// the alley's steps: level treads from the patio's level up to the square's at its top; the ground under
		// them brought down below them (it is the patio's at their foot, the slope's further up)
		{

			const Al = S.alley, top = this.heightAt( ...S.at( Al.base[ 0 ] + Al.w[ 0 ] * ( Al.len + 0.8 ), Al.base[ 1 ] + Al.w[ 1 ] * ( Al.len + 0.8 ) ) );
			// (its treads long at the foot, shorter as it climbs: photo references/...-2132-716c22e4-...)
			const RUNS = [ 1.4, 1.3, 1.1, 0.95, 0.85, 0.75, 0.75, 0.7, 0.7, 0.7 ], total = RUNS.reduce( ( x, r ) => x + r, 0 );
			const y0 = this.smTravessa.alleyFoot, rise = ( top - y0 ) / RUNS.length, run = Al.len / RUNS.length;
			const steps = [];
			let s0 = 0;
			for ( let k = 0; k < RUNS.length; k ++ ) {

				const s1 = s0 + RUNS[ k ] * Al.len / total;
				steps.push( { s0, s1, y: y0 + rise * ( k + 1 ) } );
				s0 = s1;

			}

			this.smTravessa.alley = { steps, top, run, rise };
			const P0 = S.at( ...Al.base ), w = [ S.u[ 0 ] * Al.w[ 0 ] + S.n[ 0 ] * Al.w[ 1 ], S.u[ 1 ] * Al.w[ 0 ] + S.n[ 1 ] * Al.w[ 1 ] ];
			const l = [ S.u[ 0 ] * Al.l[ 0 ] + S.n[ 0 ] * Al.l[ 1 ], S.u[ 1 ] * Al.l[ 0 ] + S.n[ 1 ] * Al.l[ 1 ] ];
			// (not past its sides: the square's ground behind the wall on its left stays up)
			this._stroke( [ P0, [ P0[ 0 ] + w[ 0 ] * ( Al.len + 1 ), P0[ 1 ] + w[ 1 ] * ( Al.len + 1 ) ] ], Al.W / 2, 0.3, ( k, t ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const sv = ( x - P0[ 0 ] ) * w[ 0 ] + ( z - P0[ 1 ] ) * w[ 1 ];
				const st = steps.find( ( q ) => sv >= q.s0 - 0.3 && sv < q.s1 + 0.3 );
				const y = sv > Al.len ? top : st ? st.y - rise - 0.1 : null;
				if ( y !== null && heights[ k ] > y ) heights[ k ] = lerp( heights[ k ], y, t );

			} );

		}


		// last, under the plates (smPlates) the ground brought down out of sight: under the patio's all over (its
		// edges are walls and the steps' ends); under the square's, and past its open edges eased to its level
		{

			const PL = S.plates, yP = this.smTravessa.patio, yS = this.smTravessa.square, poly = PL.square.pts, open = PL.square.open;
			const toW = ( q ) => S.at( q[ 0 ], q[ 1 ] ), polyW = poly.map( toW );
			const xs = polyW.concat( [ S.at( PL.patio.d0 - 1, 0 ), S.at( PL.patio.d1 + 1, 0 ), S.at( PL.patio.d0 - 1, 8 ), S.at( PL.patio.d1 + 1, 8 ) ] );
			const F = 3;
			const i0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 0 ] ) ) - F - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 0 ] ) ) + F - origin ) / texel ) );
			const j0 = Math.max( 0, Math.floor( ( Math.min( ...xs.map( ( q ) => q[ 1 ] ) ) - F - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( ...xs.map( ( q ) => q[ 1 ] ) ) + F - origin ) / texel ) );
			for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel, k = j * res + i;
				const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ];
				const P = PL.patio;
				// (on under the walls round it and a texel past their backs, so the ground behind can't pull its edge up
				// through the plate; the square's plate covers it there)
				const hiP = P.hi( d ), lim = hiP >= S.wall[ 1 ][ 1 ] - 1e-6 ? 7.6 : hiP + 0.3; // (under the back wall, or by the parapet)
				// (and under the high corner at the wall's far end, Town's, which the wall's line leaves outside it)
				if ( ( d > P.d0 - 1.6 && d < P.d1 + 0.3 && a > P.lo( d ) - 0.2 && a < lim ) || ( d > - 6.4 && d < - 4.2 && a > 2.4 && a < 5.5 ) ) {

					heights[ k ] = yP - 0.3;
					continue;

				}

				let dOpen = Infinity, dEdge = Infinity;
				for ( let e = 0; e < polyW.length; e ++ ) {

					if ( ! open[ e ] ) continue;
					const [ dd ] = segmentDistance( x, z, polyW[ e ], polyW[ ( e + 1 ) % polyW.length ] );
					dEdge = Math.min( dEdge, dd );
					if ( open[ e ] === true ) dOpen = Math.min( dOpen, dd );

				}

				if ( pointInPolygon( x, z, polyW ) ) heights[ k ] = yS - 0.3 * smoothstep( 0.4, 1.3, dEdge );
				else if ( dOpen < F ) heights[ k ] = lerp( heights[ k ], yS, 1 - smoothstep( 0.5, F, dOpen ) );

			}

		}

		// and under the bend's two treads, out of sight: below its diagonal kerb the Travessa Arco da Cadeia's last
		// (its lane's end widened toward the planter), above it the Travessa de Santa Maria's first
		{

			const C = cadeiaLane(), yA = this.smTravessa.foot - 0.15, yB = this.smTravessa.steps[ 0 ].yf - 0.15, d1 = this.smTravessa.steps[ 0 ].d1;
			this._stroke( [ S.at( - 7, 0 ), S.at( 4, - 0.5 ) ], 3.6, 0.5, ( k ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ];
				const dc = ( x - C.o[ 0 ] ) * C.u[ 0 ] + ( z - C.o[ 1 ] ) * C.u[ 1 ], ac = ( x - C.o[ 0 ] ) * C.n[ 0 ] + ( z - C.o[ 1 ] ) * C.n[ 1 ];
				if ( S.kink.side( x, z ) > 0 ) {

					if ( a > S.aR - 0.3 && a < S.aW( d ) + 0.5 && d + S.skew * a < d1 ) heights[ k ] = Math.min( heights[ k ], yB );

				} else if ( dc > C.dEnd - 2 && ac > C.a0 - 0.3 && ac < 5.3 ) heights[ k ] = Math.min( heights[ k ], yA );

			} );

		}

		// and under the first tread falling to the small court by the high corner (pocket)
		{

			const PK = this.smTravessa.pocket;
			this._stroke( [ S.at( - 6.5, 1 ), S.at( 3, 1 ) ], 4.3, 0.3, ( k ) => {

				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				const d = ( x - S.A[ 0 ] ) * S.u[ 0 ] + ( z - S.A[ 1 ] ) * S.u[ 1 ], a = ( x - S.A[ 0 ] ) * S.n[ 0 ] + ( z - S.A[ 1 ] ) * S.n[ 1 ], dp = d + S.skew * a;
				if ( ( S.kink.side( x, z ) > 0 && dp > PK.dp1 + 0.3 ) || a > S.aW( d ) + 0.5 || d < - 6.4 ) return;
				// (below the diagonal the bend's tread, a step under it: under that)
				heights[ k ] = Math.min( heights[ k ], ( S.kink.side( x, z ) > 0 ? PK.at( x, z ) : PK.yL - PK.step ) - 0.2 ); // (under the bend's, at most a step under the court's)

			} );

		}

	}

	// Rua da Porta da Senhora da Graça, outside the walls north from Porta Este (photo
	// references/...-inicio-de-rua-entre-porta-este-e-nordest): it runs along the curtain's foot, so _shapeWall
	// pulled it down with the ground there; it keeps the real ground, from the wall's face to its far side,
	// smoothed along it, and is paved. this.senhoraDaGraca tells Walls where.
	_senhoraDaGraca() {

		const st = OSM.streets.find( ( q ) => q.id === SENHORA_DA_GRACA.street );
		if ( ! st || ! this.unshaped ) return;
		const { res, texel, origin, heights } = this;
		const pts = st.pts.filter( ( [ x, z ] ) => z <= SENHORA_DA_GRACA.from && z >= SENHORA_DA_GRACA.to );
		pts.unshift( [ 80.2, 48.5 ] );
		// the ground along it before the walls' shaping, averaged over a few metres
		const cum = [ 0 ];
		for ( let i = 1; i < pts.length; i ++ ) cum.push( cum[ i - 1 ] + Math.hypot( pts[ i ][ 0 ] - pts[ i - 1 ][ 0 ], pts[ i ][ 1 ] - pts[ i - 1 ][ 1 ] ) );
		const L = cum[ cum.length - 1 ];
		const at = ( s ) => {

			let i = 0;
			while ( i < pts.length - 2 && cum[ i + 1 ] < s ) i ++;
			const t = clamp( ( s - cum[ i ] ) / ( cum[ i + 1 ] - cum[ i ] ), 0, 1 );
			return [ pts[ i ][ 0 ] + ( pts[ i + 1 ][ 0 ] - pts[ i ][ 0 ] ) * t, pts[ i ][ 1 ] + ( pts[ i + 1 ][ 1 ] - pts[ i ][ 1 ] ) * t ];

		};
		const orig = ( x, z ) => {

			const i = clamp( Math.floor( ( x - origin ) / texel ), 0, res - 1 ), j = clamp( Math.floor( ( z - origin ) / texel ), 0, res - 1 );
			return this.unshaped[ j * res + i ];

		};
		const N = Math.ceil( L ), raw = [];
		for ( let i = 0; i <= N; i ++ ) raw.push( orig( ...at( L * i / N ) ) );
		// the start meets the threshold's level by Porta Este (which TerrainData's gate shaping set)
		raw[ 0 ] = this.heightAt( ...pts[ 0 ] );
		const smooth = raw.map( ( _, i ) => {

			let sum = 0, w = 0;
			for ( let k = - 3; k <= 3; k ++ ) {

				const q = raw[ clamp( i + k, 0, N ) ], wk = 4 - Math.abs( k );
				sum += q * wk; w += wk;

			}

			return sum / w;

		} );
		smooth[ 0 ] = raw[ 0 ];
		const y = ( s ) => {

			const f = clamp( s / L, 0, 1 ) * N, i = Math.min( N - 1, Math.floor( f ) );
			return lerp( smooth[ i ], smooth[ i + 1 ], f - i );

		};
		const HALF = 2.6, line = Array.from( { length: N + 1 }, ( _, i ) => at( L * i / N ) );
		this._stroke( line, HALF + 4, 0, ( k ) => {

			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			let best = null;
			for ( let i = 0; i + 1 < line.length; i ++ ) {

				const [ d, u ] = segmentDistance( x, z, line[ i ], line[ i + 1 ] );
				if ( ! best || d < best.d ) best = { d, s: L * ( i + u ) / N, i, u };

			}

			const a = line[ best.i ], b2 = line[ best.i + 1 ];
			// the side: toward the wall (west, the walls' side) or away from it
			const side = ( b2[ 0 ] - a[ 0 ] ) * ( z - a[ 1 ] ) - ( b2[ 1 ] - a[ 1 ] ) * ( x - a[ 0 ] );
			const toWall = side < 0;
			if ( best.d <= HALF || toWall ) {

				// the street, and between it and the wall's foot: level across with it
				if ( this.inside[ k ] ) return;
				heights[ k ] = y( best.s );
				if ( best.d <= HALF ) {

					this.path[ k ] = 255;
					this.scarp[ k ] = 255;

				}

			} else heights[ k ] = lerp( y( best.s ), heights[ k ], smoothstep( HALF, HALF + 4, best.d ) );

		} );
		this.senhoraDaGraca = { line, y, length: L, HALF };

	}

	// The lane up from the steps outside Porta do Vale (VALE_LANE): nearly level, from the ground at its start
	// to the ground at its end, eased into the ground beside it (not under the block by the gate: its west
	// wall stands along it).
	_valeLane() {

		const { pts: [ A, B ], half, ease } = VALE_LANE, { res, texel, origin, heights } = this;
		const y0 = this.heightAt( ...A ), y1 = this.heightAt( ...B ), L = Math.hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
		const ux = ( B[ 0 ] - A[ 0 ] ) / L, uz = ( B[ 1 ] - A[ 1 ] ) / L, R = half + ease;
		const i0 = Math.max( 0, Math.floor( ( Math.min( A[ 0 ], B[ 0 ] ) - R - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( A[ 0 ], B[ 0 ] ) + R - origin ) / texel ) );
		const j0 = Math.max( 0, Math.floor( ( Math.min( A[ 1 ], B[ 1 ] ) - R - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( A[ 1 ], B[ 1 ] ) + R - origin ) / texel ) );
		const V = VALE_STEPS;
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const s = clamp( ( x - A[ 0 ] ) * ux + ( z - A[ 1 ] ) * uz, 0, L ), d = Math.hypot( x - A[ 0 ] - ux * s, z - A[ 1 ] - uz * s );
			if ( d > R ) continue;
			// (the block: east of its west wall's line, which runs along t through the steps' top)
			const ox = x - V.o[ 0 ], oz = z - V.o[ 1 ];
			if ( ox * V.n[ 0 ] + oz * V.n[ 1 ] < V.run - 0.2 && ox * V.t[ 0 ] + oz * V.t[ 1 ] < 0 ) continue;
			const k = j * res + i;
			heights[ k ] = lerp( lerp( y0, y1, s / L ), heights[ k ], smoothstep( half, R, d ) );

		}

	}

	// The steps outside Porta do Vale (VALE_STEPS, valeStepsAt): the ground just under their treads and ramps,
	// eased past the outermost ramp into the ground as it was; cobbled. this.valeSteps tells Walls the levels:
	// the street's before the way out, the lane's at the top.
	_valeSteps() {

		const V = VALE_STEPS, { res, texel, origin, heights } = this;
		const top = this.heightAt( V.o[ 0 ] + V.n[ 0 ] * ( V.run + 0.6 ) + V.t[ 0 ] * 1.2, V.o[ 1 ] + V.n[ 1 ] * ( V.run + 0.6 ) + V.t[ 1 ] * 1.2 );
		const bottom = this.heightAt( ...V.street ), rise = ( top - bottom ) / V.N, level = ( k ) => bottom + k * rise;
		const r1 = ( V.N - 1 ) / 2 * V.run / V.N + V.apron, EASE = 4, reach = V.width + ( r1 + EASE ) * V.stretch + 1;
		const i0 = Math.max( 0, Math.floor( ( V.o[ 0 ] - reach - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( V.o[ 0 ] + reach - origin ) / texel ) );
		const j0 = Math.max( 0, Math.floor( ( V.o[ 1 ] - reach - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( V.o[ 1 ] + reach - origin ) / texel ) );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel - V.o[ 0 ], z = origin + ( j + 0.5 ) * texel - V.o[ 1 ];
			const h = valeStepsAt( x * V.t[ 0 ] + z * V.t[ 1 ], x * V.n[ 0 ] + z * V.n[ 1 ], level );
			if ( ! h ) continue;
			const k = j * res + i;
			if ( h.y !== null ) heights[ k ] = h.y - 0.03;
			else if ( h.r < r1 + EASE ) heights[ k ] = lerp( h.outer - 0.03, heights[ k ], smoothstep( r1, r1 + EASE, h.r ) );
			else continue;
			this.path[ k ] = 255;
			this.scarp[ k ] = 255;

		}

		this.valeSteps = { top, rise, level };

	}

	// The stairs by the library (BIBLIOTECA): one long flight of cobbled steps from the street's level to a
	// landing level with the square, the ground under them a little below; paved. this.biblioteca tells Walls
	// where the steps go.
	_escadariaBiblioteca() {

		const B = BIBLIOTECA, { res, texel, origin, heights } = this;
		const side = ( line ) => ( x ) => {

			for ( let i = 0; i + 1 < line.length; i ++ ) {

				const [ xa, za ] = line[ i ], [ xb, zb ] = line[ i + 1 ];
				if ( x <= xa && x >= xb ) return za + ( zb - za ) * ( xa - x ) / ( xa - xb );

			}

			return x > line[ 0 ][ 0 ] ? line[ 0 ][ 1 ] : line[ line.length - 1 ][ 1 ];

		};
		const north = side( B.north ), south = side( B.south );
		const zc = ( x ) => ( north( x ) + south( x ) ) / 2;
		const yB = this.heightAt( B.xb + 0.6, zc( B.xb ) ), yT = this.heightAt( 25.5, 65.5 );
		const N = Math.round( ( B.xb - B.xt ) / 0.42 ), tread = ( B.xb - B.xt ) / N, rise = ( yT - yB ) / N;
		// the walking surface (on the flight, the line of its nosings)
		const surf = ( x ) => x >= B.xb ? yB : x <= B.xt ? yT : yB + ( B.xb - x ) / ( B.xb - B.xt ) * ( yT - yB );
		const i0 = Math.max( 0, Math.floor( ( B.xw - 1 - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( B.xb + 3 - origin ) / texel ) );
		const j0 = Math.max( 0, Math.floor( ( 66 - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( 75 - origin ) / texel ) );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			if ( x < B.xw || z < north( x ) - 0.3 || z > south( x ) + 0.3 ) continue;
			const k = j * res + i;
			// (into the street's level over its last 3 m)
			const t = 1 - smoothstep( B.xb, B.xb + 3, x );
			heights[ k ] = lerp( heights[ k ], surf( x ) - ( x > B.xt && x < B.xb ? 0.3 : 0.02 ), t );
			this.path[ k ] = 255;
			this.scarp[ k ] = 255;

		}

		this.biblioteca = { north, south, surf, yB, yT, N, tread, rise, xb: B.xb, xt: B.xt, xw: B.xw };

	}

	// Rua Direita beside the walled garden below São Tiago (SAO_TIAGO_GARDEN): the LiDAR slopes it down into the
	// garden, which lies a metre or two lower; in the photo the street runs level across to the wall's foot.
	// this.saoTiago tells Walls where the wall goes and the street's level along it.
	_saoTiagoGarden() {

		const G = SAO_TIAGO_GARDEN, { res, heights } = this;
		// the street's level by z, from its middle (sampled before any of it changes)
		const zs = [];
		for ( let z = - 150; z <= - 112; z += 1 ) {

			const L = G.street, i = z < L[ 1 ][ 1 ] ? 1 : 0, [ xa, za ] = L[ i ], [ xb, zb ] = L[ i + 1 ];
			const x = xa + ( xb - xa ) * clamp( ( z - za ) / ( zb - za ), 0, 1 );
			zs.push( this.heightAt( x, z ) );

		}

		const level = ( z ) => {

			const f = clamp( z + 150, 0, zs.length - 1.001 ), i = Math.floor( f );
			return lerp( zs[ i ], zs[ i + 1 ], f - i );

		};
		// from the street's middle to the wall's face (and a little under it)
		this._stroke( [ [ - 11.1, - 115.2 ], [ - 11.4, - 142.4 ] ], 1.45, 0.6, ( k, w ) => {

			const z = this.origin + ( Math.floor( k / res ) + 0.5 ) * this.texel;
			heights[ k ] = lerp( heights[ k ], level( z ), w );
			if ( w > 0.5 ) {

				this.path[ k ] = 255;
				this.scarp[ k ] = 255;

			}

		} );
		this.saoTiago = { wall: G.wall, level };

	}

	// The steps before São Tiago (SAO_TIAGO_STEPS): the LiDAR has them as a hump; the square runs level at the
	// street's height under them and a little round them, paved. this.saoTiagoSteps tells Walls where.
	_saoTiagoSteps() {

		const S = SAO_TIAGO_STEPS, { res, texel, origin, heights } = this;
		const L = Math.hypot( S.b[ 0 ] - S.a[ 0 ], S.b[ 1 ] - S.a[ 1 ] ), e = [ ( S.b[ 0 ] - S.a[ 0 ] ) / L, ( S.b[ 1 ] - S.a[ 1 ] ) / L ], n = [ - e[ 1 ], e[ 0 ] ];
		const rise = ( S.top - S.street ) / S.N, r = ( k ) => S.r0 + k * S.tread, RB = r( S.N - 1 );
		// how far ( s, d ) is outside the bottom step's outline (< 0 inside)
		const outside = ( s, d ) => {

			if ( s > S.sC && d > S.dC ) return Math.hypot( s - S.sC, d - S.dC ) - RB;
			return Math.max( s - S.sC - RB, d - S.dC - RB, S.w - ( S.N - 1 ) * S.tread - s );

		};
		const i0 = Math.floor( ( - 20 - origin ) / texel ), i1 = Math.ceil( ( - 2 - origin ) / texel ), j0 = Math.floor( ( - 173 - origin ) / texel ), j1 = Math.ceil( ( - 160 - origin ) / texel );
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const s = ( x - S.a[ 0 ] ) * e[ 0 ] + ( z - S.a[ 1 ] ) * e[ 1 ], d = ( x - S.a[ 0 ] ) * n[ 0 ] + ( z - S.a[ 1 ] ) * n[ 1 ];
			if ( d < - 0.5 ) continue;
			const o = outside( s, d );
			if ( o > 1.5 ) continue;
			const k = j * res + i, w = 1 - smoothstep( 0.2, 1.5, o );
			heights[ k ] = lerp( heights[ k ], o < 0 ? Math.min( heights[ k ], S.street - 0.05 ) : S.street - 0.02, w );
			this.path[ k ] = 255;
			this.scarp[ k ] = 255;

		}

		// and the whole square paved, from Rua Direita to the church and the castle's gate (photo references/...-1707-
		// a1982be4-..., from the top of the street: setts everywhere, no bare ground)
		this._fill( [ [ - 16.2, - 145.6 ], [ - 4.3, - 146.8 ], [ - 3.9, - 149.5 ], [ - 2.8, - 160.5 ], [ 5.8, - 159.8 ], [ 6.2, - 164.7 ], [ 10.5, - 165.5 ], [ 10.5, - 171 ], [ - 2.7, - 173.5 ], [ - 13, - 170.5 ], [ - 18.6, - 165.3 ], [ - 17.7, - 157.6 ] ], ( k ) => {

			// (the LiDAR's hump before the castle's gate, past the tower, eased down to the square's level)
			const x = origin + ( k % res + 0.5 ) * texel;
			if ( x > 1 ) heights[ k ] = Math.min( heights[ k ], 67.6 + Math.max( 0, x - 6 ) * 0.35 );
			this.path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );
		this.saoTiagoSteps = { ...S, e, n, length: L, rise, r };

	}

	// ORNELAS_EAST: the street's levels; the garden 1.4 m over the street at the wall's corner (never lowering the ground, which
	// climbs to the curtain). this.ornelasEast tells Town the wall's top, 0.3 m over it.
	_ornelasEast() {

		const E = ORNELAS_EAST, { heights, res, texel, origin } = this;
		// the street an even climb from point to point, without the ground's small waves
		const R = E.street, ys = R.map( ( q ) => this.heightAt( q[ 0 ], q[ 1 ] ) );
		this._stroke( R, 3.4, 3, ( k, t ) => {

			if ( this.inside[ k ] ) return;
			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
			let best = null;
			for ( let i = 0; i + 1 < R.length; i ++ ) {

				const [ d, u ] = segmentDistance( x, z, R[ i ], R[ i + 1 ] );
				if ( ! best || d < best.d ) best = { d, y: lerp( ys[ i ], ys[ i + 1 ], u ) };

			}

			heights[ k ] = lerp( heights[ k ], best.y, 1 - smoothstep( 3.4, 6.4, best.d ) );

		} );
		// on up the street from the white wall, past the stone steps and the long cream front, one even grade to the
		// top of its straight run and a gentler one beyond (photo references/...-img-4384): no waves, level across
		{

			const U = [ [ 41.8, 131.3 ], [ 33.5, 135.9 ], [ 23.8, 141.2 ], [ 14.2, 151.4 ], [ 1, 170 ], [ - 24.6, 210.9 ] ];
			const cum = [ 0 ];
			for ( let i = 0; i + 1 < U.length; i ++ ) cum.push( cum[ i ] + Math.hypot( U[ i + 1 ][ 0 ] - U[ i ][ 0 ], U[ i + 1 ][ 1 ] - U[ i ][ 1 ] ) );
			const along = ( d ) => {

				let i = 0;
				while ( i + 2 < U.length && d > cum[ i + 1 ] ) i ++;
				const u = ( d - cum[ i ] ) / ( cum[ i + 1 ] - cum[ i ] );
				return [ lerp( U[ i ][ 0 ], U[ i + 1 ][ 0 ], u ), lerp( U[ i ][ 1 ], U[ i + 1 ][ 1 ], u ) ];

			};
			const KNOTS = [ 0, 75, 108 ].map( ( d ) => [ d, this.heightAt( ...along( d ) ) ] );
			const grade = ( d ) => d <= KNOTS[ 1 ][ 0 ] ? lerp( KNOTS[ 0 ][ 1 ], KNOTS[ 1 ][ 1 ], d / KNOTS[ 1 ][ 0 ] ) : lerp( KNOTS[ 1 ][ 1 ], KNOTS[ 2 ][ 1 ], clamp01( ( d - KNOTS[ 1 ][ 0 ] ) / ( KNOTS[ 2 ][ 0 ] - KNOTS[ 1 ][ 0 ] ) ) );
			this._stroke( U, 7, 3, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				// (not behind the white wall: the garden there keeps its ground)
				if ( pointInPolygon( x, z, E.upperGarden ) ) return;
				let best = null;
				for ( let i = 0; i + 1 < U.length; i ++ ) {

					const [ d, u ] = segmentDistance( x, z, U[ i ], U[ i + 1 ] );
					if ( ! best || d < best.d ) best = { d, at: cum[ i ] + u * ( cum[ i + 1 ] - cum[ i ] ) };

				}

				const w = ( 1 - smoothstep( 4.2, 7, best.d ) ) * smoothstep( 0, 3, best.at ) * ( 1 - smoothstep( 100, 108, best.at ) );
				heights[ k ] = lerp( heights[ k ], grade( best.at ), w );

			} );

		}

		// and its last stretch up to the square, near the top (photo references/...-img-4383): one even grade too
		{

			const U = E.topStreet, cum = [ 0 ];
			for ( let i = 0; i + 1 < U.length; i ++ ) cum.push( cum[ i ] + Math.hypot( U[ i + 1 ][ 0 ] - U[ i ][ 0 ], U[ i + 1 ][ 1 ] - U[ i ][ 1 ] ) );
			const Ltot = cum.at( - 1 ), y0 = this.heightAt( ...U[ 0 ] ), y1 = this.heightAt( ...U.at( - 1 ) );
			this._stroke( U, 6.5, 3, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				let best = null;
				for ( let i = 0; i + 1 < U.length; i ++ ) {

					const [ d, u ] = segmentDistance( x, z, U[ i ], U[ i + 1 ] );
					if ( ! best || d < best.d ) best = { d, at: cum[ i ] + u * ( cum[ i + 1 ] - cum[ i ] ) };

				}

				const w = ( 1 - smoothstep( 4.4, 6.5, best.d ) ) * smoothstep( 0, 3, best.at ) * ( 1 - smoothstep( Ltot - 3, Ltot, best.at ) );
				heights[ k ] = lerp( heights[ k ], lerp( y0, y1, best.at / Ltot ), w );

			} );

		}

		// down to the fork: one even climb, the ground rising a little toward the curtain, no step in it
		{

			const C = E.climb, y0 = this.heightAt( ...C[ 0 ] ), y1 = this.heightAt( ...C[ 2 ] ), z0 = C[ 0 ][ 1 ], z1 = C[ 2 ][ 1 ];
			this._stroke( C, 4, 3, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				let d = Infinity;
				for ( let i = 0; i + 1 < C.length; i ++ ) d = Math.min( d, segmentDistance( x, z, C[ i ], C[ i + 1 ] )[ 0 ] );
				const u = clamp01( ( z - z0 ) / ( z1 - z0 ) ), w = ( 1 - smoothstep( 4, 7, d ) ) * ( 1 - smoothstep( 106.5, 109.5, z ) );
				heights[ k ] = lerp( heights[ k ], lerp( y0, y1, u ) + 0.12 * ( 75 - x ), w * smoothstep( 88, 92, z ) );

			} );
			// and on along the curtain no bank at its foot: the setts run up to it
			this._stroke( [ [ 71, 88 ], [ 72.4, 68 ], [ 73.3, 60 ] ], 1.5, 1.5, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				heights[ k ] = Math.min( heights[ k ], this.heightAt( x + 3, z ) + 0.15 );

			} );
			// the lower street, level across, up to the wall's foot; the upper street held up behind the wall
			const L = E.low, ls = L.map( ( q ) => this.heightAt( q[ 0 ], q[ 1 ] ) );
			this._stroke( L, 2.7, 1, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				let best = null;
				for ( let i = 0; i + 1 < L.length; i ++ ) {

					const [ d, u ] = segmentDistance( x, z, L[ i ], L[ i + 1 ] );
					if ( ! best || d < best.d ) best = { d, y: lerp( ls[ i ], ls[ i + 1 ], u ) };

				}

				heights[ k ] = lerp( heights[ k ], best.y, 1 - smoothstep( 2.7, 3.7, best.d ) );

			} );
			this._fill( E.forkUpper, ( k ) => {

				heights[ k ] = Math.max( heights[ k ], 36.1 );

			} );

		}

		const y = this.heightAt( ...E.wall[ 1 ] ) + 1.4;
		// the wall's top about 1.8 m over the street all the way up it, following its slope, never under the corner's
		// by the garden steps; the gardens behind 0.3 m under it
		const WALL_H = 1.8;
		const topsAlong = ( W ) => W.map( ( q, i ) => {

			const a = W[ Math.max( 0, i - 1 ) ], b = W[ Math.min( W.length - 1, i + 1 ) ], L = Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] );
			const nx = ( b[ 1 ] - a[ 1 ] ) / L, nz = - ( b[ 0 ] - a[ 0 ] ) / L;
			return Math.max( y + 0.3, this.heightAt( q[ 0 ] + nx * 1.2, q[ 1 ] + nz * 1.2 ) + WALL_H );

		} );
		const wallTops = topsAlong( E.wall ), UW = E.upperWall, upperTops = topsAlong( UW );
		// (the two stretches meet at one point: one top there)
		upperTops[ 0 ] = wallTops[ wallTops.length - 1 ] = Math.max( upperTops[ 0 ], wallTops.at( - 1 ) );
		const underTop = ( W, tops, x, z ) => {

			let best = null;
			for ( let i = 0; i + 1 < W.length; i ++ ) {

				const [ d, u ] = segmentDistance( x, z, W[ i ], W[ i + 1 ] );
				if ( ! best || d < best.d ) best = { d, y: lerp( tops[ i ], tops[ i + 1 ], u ) };

			}

			return best.y - 0.3;

		};
		const at = ( k ) => [ origin + ( k % res + 0.5 ) * texel, origin + ( Math.floor( k / res ) + 0.5 ) * texel ];
		this._fill( E.upperGarden, ( k ) => {

			if ( this.inside[ k ] ) return;
			heights[ k ] = Math.max( heights[ k ], underTop( UW, upperTops, ...at( k ) ) );

		} );
		this._fill( E.garden, ( k ) => {

			heights[ k ] = Math.max( heights[ k ], y, underTop( E.wall, wallTops, ...at( k ) ) );

		} );
		// and at the top of the stone steps by the curtain, the garden level with their landing right up to the
		// curtain's foot (Town._ornelasUpper: s along the curtain, q out from it)
		{

			const P = ( sv, q ) => [ 19.37 + 0.62 * sv + 0.78 * q, 139 - 0.78 * sv + 0.63 * q ];
			this._fill( [ P( 0, - 0.3 ), P( 3.2, - 0.3 ), P( 3.2, 2.1 ), P( 0, 2.1 ) ], ( k ) => {

				heights[ k ] = Math.max( heights[ k ], upperTops.at( - 1 ) - 0.3 );

			} );

		}
		this.ornelasEast = { ...E, top: y + 0.3, forkTop: 36.4, wallTops, upperTops };

	}

	// rasterize a thick polyline: cb( k, t ) with t = 1 on the centre line .. 0 at half + soft
	_stroke( pts, half, soft, cb ) {

		const { res, texel, origin } = this;
		for ( let s = 0; s + 1 < pts.length; s ++ ) {

			const a = pts[ s ], b = pts[ s + 1 ];
			const r = half + soft;
			const i0 = Math.max( 0, Math.floor( ( Math.min( a[ 0 ], b[ 0 ] ) - r - origin ) / texel ) ), i1 = Math.min( res - 1, Math.ceil( ( Math.max( a[ 0 ], b[ 0 ] ) + r - origin ) / texel ) );
			const j0 = Math.max( 0, Math.floor( ( Math.min( a[ 1 ], b[ 1 ] ) - r - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( Math.max( a[ 1 ], b[ 1 ] ) + r - origin ) / texel ) );
			for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

				const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
				const [ d ] = segmentDistance( x, z, a, b );
				if ( d < r ) cb( j * res + i, 1 - smoothstep( half, r, d ) );

			}

		}

	}

	_fill( poly, cb ) {

		const { res, texel, origin } = this;
		let z0 = Infinity, z1 = - Infinity;
		for ( const p of poly ) {

			z0 = Math.min( z0, p[ 1 ] ); z1 = Math.max( z1, p[ 1 ] );

		}

		const j0 = Math.max( 0, Math.floor( ( z0 - origin ) / texel ) ), j1 = Math.min( res - 1, Math.ceil( ( z1 - origin ) / texel ) );
		for ( let j = j0; j <= j1; j ++ ) {

			const z = origin + ( j + 0.5 ) * texel;
			const xs = [];
			for ( let a = 0, b = poly.length - 1; a < poly.length; b = a ++ ) {

				const [ xa, za ] = poly[ a ], [ xb, zb ] = poly[ b ];
				if ( ( za > z ) !== ( zb > z ) ) xs.push( xa + ( z - za ) / ( zb - za ) * ( xb - xa ) );

			}

			xs.sort( ( a, b ) => a - b );
			for ( let q = 0; q + 1 < xs.length; q += 2 ) {

				const i0 = Math.max( 0, Math.ceil( ( xs[ q ] - origin ) / texel - 0.5 ) ), i1 = Math.min( res - 1, Math.floor( ( xs[ q + 1 ] - origin ) / texel - 0.5 ) );
				for ( let i = i0; i <= i1; i ++ ) cb( j * res + i );

			}

		}

	}

	_streets() {

		const path = this.path;
		for ( const st of OSM.streets ) {

			const half = STREET_HALF[ st.highway ];
			if ( ! half || ( st.tunnel && st.tunnel !== 'building_passage' ) ) continue; // (paved under the buildings it passes)
			const paved = ! UNPAVED.has( st.surface ) && ! ( ( st.highway === 'track' || st.highway === 'path' ) && ! st.surface );
			const v = paved ? 255 : 130;
			this._stroke( st.pts, half, 0.8, ( k, t ) => {

				const q = Math.round( v * t );
				if ( q > path[ k ] ) path[ k ] = q;

			} );

		}

		// the square outside Porta da Vila, the floor of its tower and the small square inside: setts (town ground + paved), as in the photos
		for ( const poly of [ PORTA_DA_VILA_SQUARE, PORTA_DA_VILA_TOWER, PV_FORK, PV_LANE ] ) this._fill( poly, ( k ) => {

			path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );
		// the narrow way on from it, setts from wall to wall
		this._stroke( PV_ALLEY, 1.3, 0.6, ( k, t ) => {

			if ( t < 0.5 ) return;
			path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );
		this._stroke( ORNELAS, 2.6, 0.6, ( k, t ) => {

			if ( t < 0.5 ) return;
			path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );
		// the strip along the curtain beside Rua Dom João de Ornelas: worn ground (a dusty track's), patches of
		// setts, more of them toward the street, none at the wall's foot
		{

			const { street, guide, strip, pave } = ORNELAS_EAST, foot = strip.slice( 3 );
			// the setts reach the houses' fronts
			// and on up from it, past the long garden wall (photo references/...-img-4386)
			this._stroke( [ [ 41.8, 131.3 ], [ 33.5, 135.9 ], [ 23.8, 141.2 ], [ 14.2, 151.4 ] ], 3.6, 0.6, ( k, t ) => {

				if ( t < 0.5 ) return;
				path[ k ] = 255;
				this.scarp[ k ] = 255;

			} );
			this._stroke( street, 3.2, 0.6, ( k, t ) => {

				if ( t < 0.5 ) return;
				path[ k ] = 255;
				this.scarp[ k ] = 255;

			} );
			const near = ( line, x, z ) => {

				let d = Infinity;
				for ( let i = 0; i + 1 < line.length; i ++ ) d = Math.min( d, segmentDistance( x, z, line[ i ], line[ i + 1 ] )[ 0 ] );
				return d;

			};
			// down to the fork: setts right to the curtain, worn into patches in its last metre or so
			this._fill( pave, ( k ) => {

				const x = this.origin + ( k % this.res + 0.5 ) * this.texel, z = this.origin + ( Math.floor( k / this.res ) + 0.5 ) * this.texel;
				const n = this.noise2.fbm( x / 1.7, z / 1.7, 2 ) * 0.5 + 0.5;
				path[ k ] = near( ORNELAS_EAST.foot, x, z ) < 2.4 && n < 0.42 ? 110 : 255;
				this.scarp[ k ] = 255;

			} );
			this._fill( strip, ( k ) => {

				const x = this.origin + ( k % this.res + 0.5 ) * this.texel, z = this.origin + ( Math.floor( k / this.res ) + 0.5 ) * this.texel;
				const n = this.noise2.fbm( x / 2.3, z / 2.3, 2 ) * 0.5 + 0.5, toRoad = near( guide, x, z );
				// (setts all round the wall and its steps)
				const atWall = segmentDistance( x, z, [ 56.6, 115.5 ], [ 59.1, 118.9 ] )[ 0 ] < 3.2;
				path[ k ] = atWall || near( foot, x, z ) > 2.2 && n + 0.3 * ( 1 - toRoad / 3 ) > 0.55 ? 255 : 110;

			} );

		}

		// outside Porta do Vale the streets to the gate are setts too, not asphalt (photo
		// references/...-porta-nordeste-1)
		for ( const st of OSM.streets.filter( ( q ) => PORTA_DO_VALE_STREETS.includes( q.id ) ) ) this._stroke( st.pts, STREET_HALF[ st.highway ], 0.6, ( k, t ) => {

			if ( t < 0.5 ) return;
			path[ k ] = 255;
			this.scarp[ k ] = 255;

		} );

		// squares (closed pedestrian ways are plazas)
		for ( const st of OSM.streets ) {

			if ( st.highway !== 'pedestrian' || st.pts.length < 4 ) continue;
			const a = st.pts[ 0 ], b = st.pts[ st.pts.length - 1 ];
			if ( a[ 0 ] !== b[ 0 ] || a[ 1 ] !== b[ 1 ] ) continue;
			this._fill( st.pts, ( k ) => {

				path[ k ] = 255;

			} );

		}

		// by Porta Este the square is the terrace the corner wall holds up: paved over the terrace, and not
		// in front of the corner wall (the earth verge there)
		const pe = this.portaEste;
		if ( pe ) {

			const { res, texel, origin } = this, TR = pe.TERRACE, H = pe.HALF;
			const at = ( k ) => pe.frame( origin + ( k % res + 0.5 ) * texel, origin + ( Math.floor( k / res ) + 0.5 ) * texel );
			// (its outline is stroked like a street too: off within that stroke's reach of it)
			if ( pe.largo ) this._stroke( pe.largo.pts, STREET_HALF.pedestrian + 0.8, 0, ( k ) => {

				const [ s, d ] = at( k );
				if ( s < TR.s0 && - d > H + 0.2 ) path[ k ] = 0;

			} );
			if ( pe.largo ) this._fill( pe.largo.pts, ( k ) => {

				const [ s, d ] = at( k );
				if ( s < TR.s0 && - d > H + 0.2 ) path[ k ] = 0;

			} );
			const c = [ [ TR.s0, H ], [ TR.s1, H ], [ TR.s1, H + TR.depth ], [ TR.s0, H + TR.depth ] ].map( ( [ s, d ] ) => {

				const p = pe.at( s );
				return [ p.x - p.lx * d, p.z - p.lz * d ];

			} );
			this._fill( c, ( k ) => {

				path[ k ] = 255;
				this.scarp[ k ] = 255;

			} );
			// and the garden in front of the corner wall
			const G = pe.GARDEN, gc = [ [ G.s0, G.front + 0.4 ], [ G.s1, G.front + 0.4 ], [ G.s1, G.back ], [ G.s0, G.back ] ].map( ( [ s, d ] ) => {

				const p = pe.at( s );
				return [ p.x - p.lx * d, p.z - p.lz * d ];

			} );
			this._fill( gc, ( k ) => {

				path[ k ] = 255;
				this.scarp[ k ] = 255;

			} );

		}

	}

	// the lane up beside Porta da Vila's flight, from its foot round its corner to the curtain and along it:
	// level across, so its steps sit on the ground rather than poking out of a slope that leans sideways, and
	// banks of setts rising either side of them (the video references/IMG_4350)
	_pvLaneLevel() {

		const C = [ [ - 54.5, 219.4 ], [ - 61.5, 218.65 ], [ - 66.1, 218.3 ], [ - 66.8, 230.8 ], [ - 69, 231.0 ], [ - 74.5, 230.6 ] ], { heights } = this;
		// the middle's heights first, before any of it changes
		const mid = C.slice( 0, - 1 ).map( ( a, s ) => {

			const b = C[ s + 1 ], out = [];
			for ( let k = 0; k <= 40; k ++ ) out.push( this.heightAt( a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * k / 40, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * k / 40 ) );
			return out;

		} );
		// from the end of the first leg, round its corner and up the second to the curtain, an even climb: the
		// ground rose a metre too steeply into the corner, over the steps (they climb about 20 cm a metre)
		// (the first leg's foot to its landing an even slope too, a little under its even steps)
		const hf = mid[ 0 ][ 0 ] - 0.1, h0 = mid[ 1 ][ 0 ] - 0.1;
		for ( let k = 0; k <= 40; k ++ ) mid[ 0 ][ k ] = lerp( hf, h0, k / 40 );
		const hc = h0 + 0.2 * Math.hypot( C[ 2 ][ 0 ] - C[ 1 ][ 0 ], C[ 2 ][ 1 ] - C[ 1 ][ 1 ] ) - 0.3, ht = mid[ 2 ][ 40 ]; // (a little under the corner's landing: the first leg's steps fall behind)
		for ( let k = 0; k <= 40; k ++ ) {

			mid[ 1 ][ k ] = lerp( h0, hc, k / 40 );
			mid[ 2 ][ k ] = lerp( hc, ht, k / 40 );

		}
		const best = new Map();
		for ( let s = 0; s + 1 < C.length; s ++ ) this._stroke( [ C[ s ], C[ s + 1 ] ], 2.4, 1.0, ( k, w ) => {

			const { res, texel, origin } = this;
			const [ d, t ] = segmentDistance( origin + ( k % res + 0.5 ) * texel, origin + ( Math.floor( k / res ) + 0.5 ) * texel, C[ s ], C[ s + 1 ] );
			// (level on the side of the strip of steps: against the Casa da Música's wall, then away from the
			// curtain; on the other side a bank rising 30 cm a metre)
			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel, a = C[ s ], b = C[ s + 1 ];
			// (the first leg level right across, its steps the lane's whole width; past the corner's landing the
			// ground low by the flight's wall, rising across to the strip of steps by the white wall (the
			// strip's side positive), easing in over 1.5 m past the landing)
			const side = ( b[ 0 ] - a[ 0 ] ) * ( z - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( x - a[ 0 ] ) > 0 ? 1 : - 1;
			const bank = s >= 2 && t < 1 ? CROSS( side * d ) * clamp01( ( t * Math.hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ) - 1.5 ) / 1.5 ) : 0;
			const f = clamp( t, 0, 1 ) * 40, i = Math.min( 39, Math.floor( f ) ), y = lerp( mid[ s ][ i ], mid[ s ][ i + 1 ], f - i ) + bank;
			const o = best.get( k );
			if ( ! o || o.w < w || ( o.w === w && o.d > d ) ) best.set( k, { w, d, y } ); // (on a tie, from the nearest segment)

		} );
		// (and setts all over it: the second leg's foot was bare earth)
		for ( const [ k, { w, y } ] of best ) {

			heights[ k ] = lerp( heights[ k ], y, w );
			if ( w > 0.5 ) this.path[ k ] = this.scarp[ k ] = 255;

		}

	}

	// along the curtain from the lane's turn into the narrow way on (PV_ALLEY): the ground always climbing, at
	// least 6 cm a metre (it dipped where the lane met the narrow way, and went flat in places), level across
	_pvClimb() {

		const P = [ [ - 67.2, 228.0 ], [ - 67.2, 230.6 ], [ - 73.8, 230.0 ], [ - 77.0, 235.3 ], [ - 83.1, 240.4 ] ], { heights } = this; // (on the strip of steps' line, round the turn)
		const L = P.slice( 1 ).map( ( b, i ) => Math.hypot( b[ 0 ] - P[ i ][ 0 ], b[ 1 ] - P[ i ][ 1 ] ) );
		const start = [ 0 ];
		for ( const l of L ) start.push( start[ start.length - 1 ] + l );
		const STEP = 0.25, n = Math.ceil( start[ start.length - 1 ] / STEP ) + 1, h = [];
		for ( let i = 0, seg = 0; i < n; i ++ ) {

			const sx = Math.min( i * STEP, start[ start.length - 1 ] );
			while ( seg < L.length - 1 && sx > start[ seg + 1 ] ) seg ++;
			const f = ( sx - start[ seg ] ) / L[ seg ], a = P[ seg ], b = P[ seg + 1 ];
			h.push( this.heightAt( a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * f, a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * f ) );

		}

		// (climbing, smoothed over a couple of metres, climbing again)
		const climb = () => {

			for ( let i = 1; i < n; i ++ ) h[ i ] = Math.max( h[ i ], h[ i - 1 ] + 0.06 * STEP );

		};
		climb();
		// (not at the ends, where a shorter window would lift them off the ground they join)
		const sm = h.map( ( v, i ) => {

			if ( i < 4 || i > n - 5 ) return v;
			let t = 0;
			for ( let j = i - 4; j <= i + 4; j ++ ) t += h[ j ];
			return t / 9;

		} );
		h.splice( 0, n, ...sm );
		climb();
		const at = ( sx ) => {

			const f = clamp( sx / STEP, 0, n - 1 ), i = Math.min( n - 2, Math.floor( f ) );
			return lerp( h[ i ], h[ i + 1 ], f - i );

		};
		const best = new Map();
		// (each texel from the nearest segment: past a segment's end its height stays put, which flattened the
		// climb where the next one took over)
		for ( let seg = 0; seg < L.length; seg ++ ) this._stroke( [ P[ seg ], P[ seg + 1 ] ], 2.0, 1.0, ( k, w ) => {

			const { res, texel, origin } = this;
			const [ d, t ] = segmentDistance( origin + ( k % res + 0.5 ) * texel, origin + ( Math.floor( k / res ) + 0.5 ) * texel, P[ seg ], P[ seg + 1 ] );
			if ( ( seg === 0 && t === 0 ) || ( seg === L.length - 1 && t === 1 ) ) return; // (nothing beyond its ends)
			// (along the curtain low by it, rising across to the strip of steps, the strip's side (north) positive;
			// easing out into the narrow way)
			const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel, a = P[ seg ], b = P[ seg + 1 ];
			const side = ( b[ 0 ] - a[ 0 ] ) * ( z - a[ 1 ] ) - ( b[ 1 ] - a[ 1 ] ) * ( x - a[ 0 ] ) > 0 ? 1 : - 1;
			const ease = seg < 2 ? 1 : seg === 2 ? clamp01( 1 - t * L[ seg ] / 2 ) : 0;
			if ( ! best.has( k ) || best.get( k ).d > d ) best.set( k, { w, d, y: at( start[ seg ] + t * L[ seg ] ) + CROSS( side * d ) * ease } );

		} );
		for ( const [ k, { w, y } ] of best ) heights[ k ] = lerp( heights[ k ], y, w );

	}

	// grass between the setts at the foot of Porta da Vila's flight and of the curtain west of it (photo
	// references/...-escadasmuralha2-1): the scrub mask over 0.86 there, which on paving in the town the shader
	// reads as weeds in the joints, the more the higher (nowhere else in the town's paving does it reach 0.86)
	_weeds() {

		const gully = this.gully;
		// (the mask from 0.86 at the edge, where the weeds give out, to full; over a wide edge, so they thin out
		// gradually)
		const weedy = ( k, t ) => {

			gully[ k ] = Math.max( gully[ k ], Math.round( 255 * ( 0.86 + 0.14 * t ) ) );

		};
		this._stroke( [ [ - 65.0, 221.5 ], [ - 65.4, 231.0 ], [ - 66, 232.4 ], [ - 77, 231.6 ] ], 0.4, 1.6, weedy );
		// and all over the open stretch where the lane comes up to the curtain and turns along it (the video
		// references/IMG_4350)
		this._stroke( [ [ - 66.3, 222.5 ], [ - 66.8, 230.5 ], [ - 69, 231 ], [ - 77, 231.2 ] ], 1.0, 3.0, weedy );
		// (thinning out toward the strip of steps, whose treads have none)
		this._stroke( [ [ - 67.3, 218.5 ], [ - 67.3, 230.3 ], [ - 74, 230 ] ], 0.6, 1.2, ( k, t ) => {

			gully[ k ] = Math.min( gully[ k ], Math.round( 255 - 40 * t ) );

		} );

	}

	_landcover() {

		const { res, texel, origin, heights, sand, gully, scarp, rock, path } = this;
		const nz = this.noise, nz2 = this.noise2;
		// OSM land use
		const scrubK = new Uint8Array( res * res ), farmK = new Uint8Array( res * res );
		for ( const l of OSM.landuse ) {

			if ( l.pts.length < 4 ) continue;
			const k = l.kind;
			if ( k === 'scrub' || k === 'wood' || k === 'forest' || k === 'heath' ) this._fill( l.pts, ( q ) => {

				scrubK[ q ] = 255;

			} );
			else if ( k === 'farmland' || k === 'meadow' || k === 'orchard' || k === 'grass' || k === 'vineyard' || k === 'village_green' ) this._fill( l.pts, ( q ) => {

				farmK[ q ] = 255;

			} );

		}

		// building coverage, blurred: town ground around the houses outside the walls
		const bcov = new Float32Array( res * res );
		for ( const b of OSM.buildings ) this._fill( b.pts, ( q ) => {

			bcov[ q ] = 1;

		} );
		const blur = boxBlur2( bcov, res, 9 );
		for ( let j = 1; j < res - 1; j ++ ) for ( let i = 1; i < res - 1; i ++ ) {

			const k = j * res + i;
			const x = origin + ( i + 0.5 ) * texel, z = origin + ( j + 0.5 ) * texel;
			const h = heights[ k ];
			const hx = ( heights[ k + 1 ] - heights[ k - 1 ] ) / ( 2 * texel ), hz = ( heights[ k + res ] - heights[ k - res ] ) / ( 2 * texel );
			const slope = Math.sqrt( hx * hx + hz * hz );
			// inside the walls, the open ground not right by a house or a street: back yards and gardens, and the
			// castle's hill (with the LiDAR's real relief), in grass, bushes and rock, not the beaten earth of the
			// streets' edges, which over grounds this big reads as sand dunes
			let wild = 0;
			if ( this.inside[ k ] && i > 3 && j > 3 && i < res - 4 && j < res - 4 ) {

				const near = ( a, d ) => Math.max( a[ k ], a[ k - d ], a[ k + d ], a[ k - d * res ], a[ k + d * res ] );
				if ( near( path, 3 ) === 0 && near( bcov, 1 ) === 0 ) wild = 1;

			}

			const town = Math.max( scarp[ k ] / 255, smoothstep( 0.08, 0.35, blur[ k ] ) ) * ( 1 - wild );
			scarp[ k ] = Math.round( town * 255 );
			// scrub on steep uncultivated slopes and in OSM scrub / woods; patches elsewhere
			const patch = nz.fbm( x / 140, z / 140, 3 ) + nz2.noise( x / 35, z / 35 ) * 0.25;
			let scrub = Math.max( scrubK[ k ] / 255, smoothstep( 0.18, 0.4, slope + patch * 0.15 ) );
			scrub = Math.max( scrub, smoothstep( 0.35, 0.55, patch ) * 0.85 );
			scrub *= 1 - town;
			// in a yard, bushes and shrubs in clumps over the grass (no fields inside the walls)
			if ( wild > 0 ) scrub = Math.max( scrub, 0.3 + 0.45 * smoothstep( - 0.1, 0.4, nz2.noise( x / 7, z / 7 ) + patch * 0.3 ) );
			// farmland on the gentler open ground
			let farm = smoothstep( 0.2, 0.08, slope ) * ( 1 - scrub ) * ( 1 - town ) * ( this.inside[ k ] ? 0 : 1 );
			farm = Math.max( farm, farmK[ k ] / 255 * ( 1 - town ) * ( this.inside[ k ] ? 0 : 1 ) );
			sand[ k ] = Math.round( clamp( farm, 0, 1 ) * 255 );
			gully[ k ] = Math.round( clamp( scrub * ( 1 - farmK[ k ] / 255 * 0.8 ), 0, 1 ) * 255 );
			// bare limestone on the steepest slopes outside the walls and on the castle hill's (not under streets)
			const r = smoothstep( 0.55, 0.95, slope + nz2.noise( x / 18, z / 18 ) * 0.25 ) * ( 1 - path[ k ] / 255 ) * ( this.inside[ k ] ? wild : 1 );
			rock[ k ] = r;

		}

		// near the top of Rua Dom João de Ornelas the setts run from the curtain and the wall to the square's edge
		this._stroke( ORNELAS_EAST.topStreet, 4.4, 0.8, ( k, t ) => {

			if ( t < 0.5 || this.inside[ k ] ) return;
			path[ k ] = 255;
			scarp[ k ] = 255;
			sand[ k ] = 0;

		} );
		// the strip of rough stones at the curtain's foot up Rua Dom João de Ornelas: paved (path) with the rough
		// flag (sand under paving: Terrain's shader lays bigger, irregular stones there), weeds in patches (gully)
		{

			const F = ORNELAS_EAST.curtainFoot;
			this._stroke( F, 1.6, 1.6, ( k ) => {

				if ( this.inside[ k ] ) return;
				const x = origin + ( k % res + 0.5 ) * texel, z = origin + ( Math.floor( k / res ) + 0.5 ) * texel;
				let d = Infinity;
				for ( let i = 0; i + 1 < F.length; i ++ ) d = Math.min( d, segmentDistance( x, z, F[ i ], F[ i + 1 ] )[ 0 ] );
				const w = 1 - smoothstep( 0.85, 1.35, d + nz2.noise( x / 2.3, z / 2.3 ) * 0.25 );
				if ( w <= 0 ) return;
				heights[ k ] -= 0.12 * w; // (a shallow gutter: Terrain's shader shapes the rest)
				path[ k ] = Math.max( path[ k ], Math.round( 255 * Math.min( 1, w * 1.5 ) ) );
				sand[ k ] = Math.max( sand[ k ], Math.round( 230 * w ) );
				gully[ k ] = Math.max( gully[ k ], Math.round( w * ( 150 + 100 * smoothstep( 0.1, 0.6, nz2.noise( x / 1.7 + 9, z / 1.7 ) ) ) ) );

			} );

		}

		// the garden over the wall beside Rua Dom João de Ornelas: planted, though the houses round it count as town
		for ( const g of [ ORNELAS_EAST.garden, ORNELAS_EAST.upperGarden ] ) this._fill( g, ( k ) => {

			path[ k ] = 0;
			scarp[ k ] = 0;
			sand[ k ] = 0;
			gully[ k ] = 255;

		} );

	}

	// ------------------------------------------------------------------ edits / queries

	heightAt( x, z ) {

		const { res, texel, origin, heights } = this;
		const fx = ( x - origin ) / texel - 0.5, fz = ( z - origin ) / texel - 0.5;
		if ( fx < 0 || fz < 0 || fx >= res - 1 || fz >= res - 1 ) return this.dem ? sampleGridLinear( this.dem.far, x, z ) : 0;
		const i = Math.floor( fx ), j = Math.floor( fz );
		const tx = fx - i, tz = fz - j;
		const k = j * res + i;
		const a = heights[ k ], b = heights[ k + 1 ], c = heights[ k + res ], d = heights[ k + res + 1 ];
		return ( a * ( 1 - tx ) + b * tx ) * ( 1 - tz ) + ( c * ( 1 - tx ) + d * tx ) * tz;

	}

	normalAt( x, z, out ) {

		const e = this.texel;
		const hx = this.heightAt( x + e, z ) - this.heightAt( x - e, z );
		const hz = this.heightAt( x, z + e ) - this.heightAt( x, z - e );
		out.set( - hx, 2 * e, - hz ).normalize();
		return out;

	}

	isInsideTown( x, z ) {

		return pointInPolygon( x, z, this.townPoly );

	}

	// min/max pyramid for CDLOD culling bounds
	buildMinMax() {

		const tile = 8; // texels per tile at the finest level
		const n = this.res / tile;
		this.mmTile = tile;
		this.mmN = n;
		const mn0 = new Float32Array( n * n ), mx0 = new Float32Array( n * n );
		const H = this.heights, res = this.res;
		for ( let tj = 0; tj < n; tj ++ ) for ( let ti = 0; ti < n; ti ++ ) {

			let mn = Infinity, mx = - Infinity;
			const jEnd = Math.min( res - 1, ( tj + 1 ) * tile ), iEnd = Math.min( res - 1, ( ti + 1 ) * tile );
			for ( let j = tj * tile; j <= jEnd; j ++ ) {

				const row = j * res;
				for ( let i = ti * tile; i <= iEnd; i ++ ) {

					const h = H[ row + i ];
					if ( h < mn ) mn = h;
					if ( h > mx ) mx = h;

				}

			}

			mn0[ tj * n + ti ] = mn;
			mx0[ tj * n + ti ] = mx;

		}

		this.mmLevels = [ { n, min: mn0, max: mx0 } ];
		let cur = this.mmLevels[ 0 ];
		while ( cur.n > 1 ) {

			const m = cur.n >> 1;
			const mn = new Float32Array( m * m ), mx = new Float32Array( m * m );
			for ( let j = 0; j < m; j ++ ) for ( let i = 0; i < m; i ++ ) {

				const a = ( 2 * j ) * cur.n + 2 * i, b = a + cur.n;
				mn[ j * m + i ] = Math.min( cur.min[ a ], cur.min[ a + 1 ], cur.min[ b ], cur.min[ b + 1 ] );
				mx[ j * m + i ] = Math.max( cur.max[ a ], cur.max[ a + 1 ], cur.max[ b ], cur.max[ b + 1 ] );

			}

			cur = { n: m, min: mn, max: mx };
			this.mmLevels.push( cur );

		}

	}

	boundsFor( x0, z0, x1, z1 ) {

		const { origin, texel, mmTile } = this;
		const span = Math.max( x1 - x0, z1 - z0 ) / ( texel * mmTile );
		const l = Math.max( 0, Math.min( this.mmLevels.length - 1, Math.ceil( Math.log2( Math.max( 1, span / 2 ) ) ) ) );
		const L = this.mmLevels[ l ];
		const ts = texel * mmTile * ( 1 << l );
		const i0 = Math.floor( ( x0 - origin ) / ts ), i1 = Math.floor( ( x1 - origin ) / ts );
		const j0 = Math.floor( ( z0 - origin ) / ts ), j1 = Math.floor( ( z1 - origin ) / ts );
		let mn = Infinity, mx = - Infinity;
		for ( let j = j0; j <= j1; j ++ ) for ( let i = i0; i <= i1; i ++ ) {

			if ( i < 0 || j < 0 || i >= L.n || j >= L.n ) continue;
			const k = j * L.n + i;
			if ( L.min[ k ] < mn ) mn = L.min[ k ];
			if ( L.max[ k ] > mx ) mx = L.max[ k ];

		}

		if ( mn === Infinity ) {

			mn = 0; mx = 0;

		}

		return [ mn - 1, mx + 2 ];

	}

}

// first crossing of segment p-q with a polyline: [x, z] or null
function segIntersect( p, q, line ) {

	for ( let i = 0; i + 1 < line.length; i ++ ) {

		const a = line[ i ], b = line[ i + 1 ];
		const d = ( q[ 0 ] - p[ 0 ] ) * ( b[ 1 ] - a[ 1 ] ) - ( q[ 1 ] - p[ 1 ] ) * ( b[ 0 ] - a[ 0 ] );
		if ( Math.abs( d ) < 1e-9 ) continue;
		const t = ( ( a[ 0 ] - p[ 0 ] ) * ( b[ 1 ] - a[ 1 ] ) - ( a[ 1 ] - p[ 1 ] ) * ( b[ 0 ] - a[ 0 ] ) ) / d;
		const u = ( ( a[ 0 ] - p[ 0 ] ) * ( q[ 1 ] - p[ 1 ] ) - ( a[ 1 ] - p[ 1 ] ) * ( q[ 0 ] - p[ 0 ] ) ) / d;
		if ( t >= 0 && t <= 1 && u >= 0 && u <= 1 ) return [ p[ 0 ] + ( q[ 0 ] - p[ 0 ] ) * t, p[ 1 ] + ( q[ 1 ] - p[ 1 ] ) * t ];

	}

	return null;

}

// separable box blur of radius r (two passes each way ~ a soft tent)
function boxBlur2( src, n, r ) {

	const tmp = new Float32Array( n * n ), out = new Float32Array( n * n );
	const pass = ( a, b, horizontal ) => {

		const inv = 1 / ( 2 * r + 1 );
		for ( let line = 0; line < n; line ++ ) {

			let acc = 0;
			const at = ( q ) => a[ horizontal ? line * n + clamp( q, 0, n - 1 ) : clamp( q, 0, n - 1 ) * n + line ];
			for ( let q = - r; q <= r; q ++ ) acc += at( q );
			for ( let q = 0; q < n; q ++ ) {

				b[ horizontal ? line * n + q : q * n + line ] = acc * inv;
				acc += at( q + r + 1 ) - at( q - r );

			}

		}

	};

	pass( src, tmp, true );
	pass( tmp, out, false );
	pass( out, tmp, true );
	pass( tmp, out, false );
	return out;

}
