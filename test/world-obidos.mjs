// Óbidos world test (CPU only, no GPU): builds the terrain, the walls and the town from the geodata and
// walks them with the real Player and colliders.
//   - the terrain spans the plain (~5 m) to the ridge (~75 m) and the curtain encloses the town
//   - gates where the streets cross the curtain, flights of steps up onto the walls
//   - Rua Direita can be walked from Porta da Vila to the castle end
//   - Porta da Vila can be walked through, in by one arch and out by the other
//   - Porta Este too, and up the flight of steps inside it
//   - Porta do Vale, round the corner of its covered passage
//   - every flight of steps can be climbed onto the wall walk
//   - on the walk the parapet holds you in; stepping off the town side drops you into the street
//   node test/world-obidos.mjs
import { loadDEM, OSM } from '../src/world/obidos/Geo.js';
import { TerrainData } from '../src/world/TerrainData.js';
import { Colliders } from '../src/world/Colliders.js';
import { Walls } from '../src/world/obidos/Walls.js';
import { Town } from '../src/world/obidos/Town.js';
import { Player } from '../src/player/Player.js';
import { Scene, PerspectiveCamera } from '../src/engine/index.js';

let failures = 0;
const check = ( ok, msg ) => {

	console.log( `${ ok ? 'ok  ' : 'FAIL' } ${ msg }` );
	if ( ! ok ) failures ++;

};

const dem = await loadDEM();
const T = new TerrainData( dem );
const C = new Colliders();
const W = new Walls( { scene: new Scene(), terrain: T, colliders: C, materials: {} } );
const town = new Town( { scene: new Scene(), terrain: T, colliders: C, materials: {}, walls: W } );

check( T.heightAt( - 600, - 40 ) < 15, `the Várzea west of the walls is low (${ T.heightAt( - 600, - 40 ).toFixed( 1 ) } m)` );
check( T.heightAt( 20, - 205 ) > 60, `the castle end of the ridge is high (${ T.heightAt( 20, - 205 ).toFixed( 1 ) } m)` );
check( T.isInsideTown( - 30, 60 ) && ! T.isInsideTown( - 300, 0 ), 'the curtain encloses the town' );
check( T.gates.length >= 4, `gates where streets cross the curtain: ${ T.gates.length }` );
check( W.stairs.length >= 5, `flights of steps up onto the walls: ${ W.stairs.length }` );
check( town.buildings.length > 600, `houses: ${ town.buildings.length }` );
check( town.buildings.filter( ( b ) => b.id === 299064346 ).length === 2, 'the house over Rua Padre António Almeida in two wings' );

const keys = new Set();
const input = { down: ( k ) => keys.has( k ), hit: () => false, consumeLook: () => ( { x: 0, y: 0 } ) };
const P = new Player( { camera: new PerspectiveCamera(), input, terrain: T, colliders: C } );
const walkTo = ( x, z, maxSec = 40, near = 0.6 ) => {

	for ( let i = 0; i < maxSec * 60; i ++ ) {

		const dx = x - P.position.x, dz = z - P.position.z;
		if ( Math.hypot( dx, dz ) < near ) return true;
		P.yaw = Math.atan2( - dx, - dz );
		P.update( 1 / 60 );

	}

	return false;

};

keys.add( 'KeyW' );

// Rua Direita, gate to castle
const rd = OSM.streets.find( ( s ) => s.name === 'Rua Direita' ).pts;
P.placeAt( rd[ 0 ][ 0 ], 200, rd[ 0 ][ 1 ] );
let ok = true;
for ( let k = 1; k < rd.length && ok; k ++ ) ok = walkTo( rd[ k ][ 0 ], rd[ k ][ 1 ], 40, 0.8 );
check( ok, `walked Rua Direita to (${ P.position.x.toFixed( 0 ) }, ${ P.position.z.toFixed( 0 ) })` );

// in through Porta da Vila: the outer arch, across the tower, out through the inner arch
P.placeAt( - 58.7, T.heightAt( - 58.7, 241 ) + 0.2, 241 );
ok = true;
for ( const [ x, z ] of [ [ - 58.5, 234.9 ], [ - 57.9, 229.4 ], [ - 51.8, 229 ], [ - 51.1, 225 ], [ - 50.5, 220.3 ] ] ) if ( ok ) ok = walkTo( x, z, 20, 0.6 );
check( ok, `walked in through both arches of Porta da Vila to (${ P.position.x.toFixed( 0 ) }, ${ P.position.z.toFixed( 0 ) })` );
// straight on from the outer arch is the tower's town wall
P.placeAt( - 58.5, T.heightAt( - 58.5, 231 ) + 0.2, 231 );
const blocked = ! walkTo( - 58.5, 220, 6 );
check( blocked, `the tower's town wall stops you going straight on (${ P.position.z.toFixed( 1 ) })` );

// in through Porta Este, up the slope and the broad flight to Rua Padre Nunes Tavares
const pe = T.portaEste;
ok = !! pe;
if ( ok ) {

	// through the middle of the doorway (it's 1.4 m wide), then beside the handrail
	const g = pe.gate, f = g.frame;
	P.placeAt( g.x + f.nx * 5, T.heightAt( g.x + f.nx * 5, g.z + f.nz * 5 ) + 0.2, g.z + f.nz * 5 );
	for ( const d of [ 2.5, 0, - 2.5 ] ) if ( ok ) ok = walkTo( g.x + f.nx * d, g.z + f.nz * d, 20, 0.4 );
	for ( const s of [ 6, pe.SF - 0.5, ( pe.SF + pe.ST ) / 2, pe.ST + 1, pe.length - 2 ] ) if ( ok ) {

		// beside the handrail, a little left of the middle
		const p = pe.at( s );
		ok = walkTo( p.x + p.lx * 0.8, p.z + p.lz * 0.8, 20, 0.6 );

	}

}

check( ok && P.position.y > pe.surf( pe.ST ), `walked in through Porta Este and up its steps (${ P.position.x.toFixed( 0 ) }, ${ P.position.z.toFixed( 0 ) }, y ${ P.position.y.toFixed( 1 ) })` );

// in through Porta do Vale: the arch, to the whitewashed wall ahead, then right along the covered passage
// and out into the town (OSM's building passage)
{

	const g = T.gates.find( ( q ) => Math.hypot( q.x - 97.4, q.z + 37.3 ) < 2 );
	ok = !! g;
	if ( ok ) {

		P.placeAt( 104, T.heightAt( 104, - 34.1 ) + 0.2, - 34.1 );
		for ( const [ x, z ] of [ [ g.x, g.z ], [ 93.6, - 39.2 ], [ 96.1, - 44.2 ], [ 97.4, - 47 ] ] ) if ( ok ) ok = walkTo( x, z, 20, 0.6 );

	}

	check( ok, `walked in through Porta do Vale and round its passage (${ P.position.x.toFixed( 0 ) }, ${ P.position.z.toFixed( 0 ) })` );
	// straight on from the arch is the passage's back wall
	if ( g ) P.placeAt( 95.5, T.heightAt( 95.5, - 38.2 ) + 0.2, - 38.2 );
	check( g && ! walkTo( 88, - 41.8, 6 ), `the passage's back wall stops you going straight on (${ P.position.x.toFixed( 1 ) })` );
	// and on the curtain north of it, along the walk past the house over it, up onto the tower's top
	const run = W.curtain.samples.filter( ( q ) => q.z < - 35.6 && q.z > - 50 && q.x > 96 ).sort( ( a, b ) => a.z - b.z );
	ok = run.length > 5 && W.valeTowerTop !== undefined;
	if ( ok ) {

		P.placeAt( run[ 0 ].x - run[ 0 ].nx * 0.3, run[ 0 ].y + 0.2, run[ 0 ].z - run[ 0 ].nz * 0.3 );
		for ( const q of run ) if ( ok ) ok = walkTo( q.x - q.nx * 0.3, q.z - q.nz * 0.3, 5, 0.4 );
		ok = ok && walkTo( 95, - 31, 6, 0.6 ) && Math.abs( P.position.y - W.valeTowerTop ) < 0.3;

	}

	check( ok, `along the walk past Porta do Vale's house onto its tower (y ${ P.position.y.toFixed( 1 ) } of ${ W.valeTowerTop?.toFixed( 1 ) })` );
	// and along the curtain coming up from the south, onto it as well
	const south = W.curtain.samples.filter( ( q ) => Math.abs( q.x - 86.5 ) < 1 && q.z > - 30 && q.z < - 2 ).sort( ( a, b ) => b.z - a.z );
	ok = south.length > 5 && W.valeTowerTop !== undefined;
	if ( ok ) {

		P.placeAt( south[ 0 ].x - south[ 0 ].nx * 0.3, south[ 0 ].y + 0.2, south[ 0 ].z - south[ 0 ].nz * 0.3 );
		for ( const q of south ) if ( ok ) ok = walkTo( q.x - q.nx * 0.3, q.z - q.nz * 0.3, 5, 0.4 );
		ok = ok && walkTo( 91, - 31, 6, 0.6 ) && Math.abs( P.position.y - W.valeTowerTop ) < 0.3;

	}

	check( ok, `up the curtain from the south onto the same tower (y ${ P.position.y.toFixed( 1 ) } of ${ W.valeTowerTop?.toFixed( 1 ) })` );

}

// and from just inside it up the short flight to the plane trees' bed
if ( pe ) {

	const sm = pe.FACE + 0.6, a = pe.at( sm ), b = pe.at( sm );
	P.placeAt( a.x - a.lx * 0.5, pe.surf( sm ) + 0.2, a.z - a.lz * 0.5 );
	ok = walkTo( b.x + b.lx * ( pe.HALF + 2.4 ), b.z + b.lz * ( pe.HALF + 2.4 ), 10, 0.4 );
	check( ok && P.position.y > pe.surf( sm ) + pe.BED - 0.15, `up the steps by Porta Este onto the plane trees' bed (y ${ ( P.position.y - pe.surf( sm ) ).toFixed( 2 ) } over the lane)` );

}

// up Travessa do Beneficiado, from the Calçada da Misericórdia to the garden wall's end
const ben = T.beneficiado;
if ( ben ) {

	const at = ( t ) => [ ben.from[ 0 ] + ben.dir[ 0 ] * t, ben.from[ 1 ] + ben.dir[ 1 ] * t ];
	const [ x0, z0 ] = at( 0.5 );
	P.placeAt( x0, ben.y( 0.5 ) + 0.2, z0 );
	ok = walkTo( ...at( ben.length - 0.5 ), 25, 0.5 );
	check( ok && P.position.y > ben.y( ben.length ) - 0.4, `up Travessa do Beneficiado (y ${ P.position.y.toFixed( 1 ) } of ${ ben.y( ben.length ).toFixed( 1 ) })` );

}

// up the Calçada da Misericórdia toward Santa Maria
const mis = T.misericordia;
if ( mis ) {

	const at = ( t ) => [ mis.from[ 0 ] + mis.dir[ 0 ] * t, mis.from[ 1 ] + mis.dir[ 1 ] * t ];
	const [ x0, z0 ] = at( 0.5 );
	P.placeAt( x0, mis.y( 0.5 ) + 0.2, z0 );
	ok = walkTo( ...at( mis.length - 0.5 ), 25, 0.5 );
	check( ok && P.position.y > mis.y( mis.length ) - 0.4, `up the Calçada da Misericórdia (y ${ P.position.y.toFixed( 1 ) } of ${ mis.y( mis.length ).toFixed( 1 ) })` );

}

// along Rua Padre António Almeida under the house it passes through, toward the Calçada da Misericórdia
P.placeAt( 13.9, T.heightAt( 13.9, 25.2 ) + 0.2, 25.2 );
ok = true;
for ( const [ x, z ] of [ [ 16.1, 19.2 ], [ 16.8, 17.2 ], [ 19.5, 9.5 ] ] ) if ( ok ) ok = walkTo( x, z, 20, 0.6 );
check( ok, `through the passage under the house on Rua Padre António Almeida (${ P.position.x.toFixed( 0 ) }, ${ P.position.z.toFixed( 0 ) })` );

// up the stairs by the Biblioteca Municipal, from Rua Padre Nunes Tavares to the landing at São Pedro
const bib = T.biblioteca;
if ( bib ) {

	const zc = ( x ) => ( bib.north( x ) + bib.south( x ) ) / 2 - 0.6;
	P.placeAt( bib.xb + 1.5, bib.yB + 0.2, zc( bib.xb ) );
	ok = true;
	for ( const x of [ bib.xb - 3, ( bib.xb + bib.xt ) / 2, bib.xt - 1 ] ) if ( ok ) ok = walkTo( x, zc( x ), 25, 0.5 );
	check( ok && P.position.y > bib.yT - 0.3, `up the stairs by the library (y ${ P.position.y.toFixed( 1 ) } of ${ bib.yT.toFixed( 1 ) })` );

}

// up the steps to São Tiago's door, from the square east of them, then round the fan's corner from the south
const sti = T.saoTiagoSteps;
if ( sti ) {

	const F = ( s, d ) => [ sti.a[ 0 ] + sti.e[ 0 ] * s + sti.n[ 0 ] * d, sti.a[ 1 ] + sti.e[ 1 ] * s + sti.n[ 1 ] * d ];
	for ( const [ from, label ] of [ [ [ 15, 1.2 ], 'from the east' ], [ [ 10.5, 6.5 ], 'from the south' ] ] ) {

		const [ x0, z0 ] = F( ...from );
		P.placeAt( x0, T.heightAt( x0, z0 ) + 0.2, z0 );
		ok = walkTo( ...F( 6.2, 0.8 ), 20, 0.5 );
		check( ok && P.position.y > sti.top - 0.2, `up São Tiago's steps ${ label } (y ${ P.position.y.toFixed( 2 ) } of ${ sti.top })` );

	}

}

// every flight of steps
let climbed = 0;
for ( const st of W.stairs ) {

	const b = st.bottom;
	P.placeAt( b.x, b.y + 1, b.z, P.yaw );
	keys.delete( 'KeyW' );
	for ( let i = 0; i < 20; i ++ ) P.update( 1 / 60 );
	keys.add( 'KeyW' );
	let up = true;
	for ( let k = st.steps.length - 2; k >= 0 && up; k -- ) up = walkTo( st.steps[ k ].x, st.steps[ k ].z, 5, 0.25 );
	if ( up && P.position.y > st.top - 0.3 ) climbed ++;
	else console.log( `     stuck on the flight at ( ${ st.x.toFixed( 0 ) }, ${ st.z.toFixed( 0 ) } ): y ${ P.position.y.toFixed( 2 ) } of ${ st.top.toFixed( 2 ) }` );

}

check( climbed === W.stairs.length, `climbed ${ climbed } / ${ W.stairs.length } flights of steps` );

// the L-shaped flight by Porta da Vila's inner arch comes out on the curtain walk
const pv = W.stairs.at( - 1 ).steps[ 0 ];
P.placeAt( pv.x, pv.y + 0.1, pv.z );
ok = walkTo( pv.x, 233.6, 5, 0.4 ) && walkTo( - 68, 234.2, 10, 0.5 ); // over the landing at its head
// (the tower stands higher than the curtain: the walk comes down from it, but stays well over the ground)
check( ok && P.position.y > T.heightAt( - 68, 234.2 ) + 4, `from the steps by Porta da Vila onto the curtain walk (y ${ P.position.y.toFixed( 1 ) })` );

// up the stepped lane, through the gateway beside it and along the Casa da Música's terrace
const ct = W.casaTerrace;
P.placeAt( W.lane[ 0 ].x + 1, T.heightAt( W.lane[ 0 ].x + 1, W.lane[ 0 ].z ) + 0.3, W.lane[ 0 ].z );
ok = true;
for ( const st of W.lane ) if ( ok && st.x >= ct.gate.x - 0.01 ) ok = walkTo( st.x, st.z, 5, 0.35 );
ok = ok && walkTo( ct.gate.x, ct.gate.z - 2.5, 5, 0.4 ) && walkTo( - 60.6, 205, 8, 0.4 ) && Math.abs( P.position.y - ct.floor ) < 0.1;
check( ok, `up the steps onto the Casa da Música's terrace (y ${ P.position.y.toFixed( 1 ) } of ${ ct.floor.toFixed( 1 ) })` );

// down Rua Dom João de Ornelas along the curtain to the fork: the way is clear, the door's steps can be climbed,
// the wall between the streets and the wall across the yard's mouth stop you
{

	const at = ( x, z ) => P.placeAt( x, T.heightAt( x, z ) + 0.2, z );
	at( 72, 108 );
	check( walkTo( 75, 96, 15 ) && walkTo( 76, 80, 15 ) && walkTo( 77, 66, 15 ), 'down the street along the curtain to the fork and on' );
	at( 74.6, 104.1 );
	const y0 = T.heightAt( 76.35, 104.45 );
	walkTo( 76.35, 104.45, 5, 0.08 );
	check( P.position.y > y0 + 0.25, `up the steps to the door before the fork (${ ( P.position.y - y0 ).toFixed( 2 ) } m up)` );
	// up the steps along the white wall's face, over the low rise beside the collar and left into the garden
	const wallAt = ( t, o ) => [ 59.1 - 0.592 * t + 0.806 * o, 118.9 - 0.806 * t - 0.592 * o ];
	at( ...wallAt( 1.2, 0.55 ) );
	const gardenUp = walkTo( ...wallAt( 3.45, 0.55 ), 6, 0.2 ) && walkTo( ...wallAt( 3.8, 0 ), 6, 0.2 ) && walkTo( ...wallAt( 3.4, - 1.6 ), 6, 0.3 ) && walkTo( ...wallAt( 2.2, - 3 ), 6, 0.5 );
	check( gardenUp && P.position.y > T.ornelasEast.top - 0.45, `up the steps into the garden by the white wall (y ${ P.position.y.toFixed( 2 ) } of ${ ( T.ornelasEast.top - 0.3 ).toFixed( 2 ) })` );
	// and up the street, the stone steps at the long white wall's end, into the garden behind it
	{

		const F = [ 19.37, 139 ], Q = ( sv, q ) => [ F[ 0 ] + 0.62 * sv + 0.78 * q, F[ 1 ] - 0.78 * sv + 0.63 * q ];
		at( ...Q( - 3.4, 0.65 ) );
		const ok2 = walkTo( ...Q( - 0.45, 0.65 ), 6, 0.2 ) && P.position.y > T.ornelasEast.upperTops.at( - 1 ) - 0.6 && walkTo( ...Q( 0.4, 0.8 ), 6, 0.25 ) && walkTo( ...Q( 1.6, 1.4 ), 6, 0.4 );
		check( ok2 && P.position.y > T.ornelasEast.upperTops.at( - 1 ) - 0.6, `up the stone steps by the curtain into the garden at the long wall's end (y ${ P.position.y.toFixed( 2 ) })` );

	}
	at( 83.5, 88.8 );
	const across = walkTo( 81.5, 84.5, 3, 0.4 );
	check( ! across, 'the wall at the fork stops you from the lower street' );
	at( 79, 75 );
	const inYard = walkTo( 85, 74.7, 3, 0.4 );
	check( ! inYard, 'the green gate stops you at the yard' );

}

// along the walk, then into the parapet, then off the town side
const S = W.curtain.samples;
const i0 = Math.floor( S.length * 0.3 );
const q0 = S[ i0 ];
P.placeAt( q0.x - q0.nx * 0.3, q0.y + 0.2, q0.z - q0.nz * 0.3 );
let onWalk = true;
for ( let k = i0 + 1; k < i0 + 60; k ++ ) {

	const q = S[ k ];
	walkTo( q.x - q.nx * 0.3, q.z - q.nz * 0.3, 5, 0.3 );
	if ( Math.abs( P.position.y - q.y ) > 0.4 ) onWalk = false;

}

check( onWalk, 'stayed on the wall walk for 36 m' );
const q = S[ i0 + 60 ];
P.placeAt( q.x, q.y + 0.1, q.z );
P.yaw = Math.atan2( - q.nx, - q.nz );
for ( let i = 0; i < 120; i ++ ) P.update( 1 / 60 );
const out = ( P.position.x - q.x ) * q.nx + ( P.position.z - q.z ) * q.nz;
check( out < 0.8 && P.position.y > q.y - 0.3, `the parapet holds (${ out.toFixed( 2 ) } m outward)` );
P.yaw = Math.atan2( q.nx, q.nz );
for ( let i = 0; i < 150; i ++ ) P.update( 1 / 60 );
check( P.position.y < q.y - 1.5, `stepping off the town side drops into the street (${ ( P.position.y - q.y ).toFixed( 1 ) } m)` );

console.log( failures ? `${ failures } failed` : 'all passed' );
process.exit( failures ? 1 : 0 );
