// Sims the last search's winners against other gear sets on the same dice: the sim's own presets, and any file with an
// `equipment` or `items` list named on the command line.
//   node bench/compare.js [file...]
'use strict';
const fs = require('fs');
const path = require('path');
const { GameData, REPO_DIR, MAIN_HAND, HAND, SLOTS } = require('../lib/data');
const { Sources } = require('../lib/sources');
const { Filters, normalizeProfile } = require('../lib/filters');
const { Engine } = require('../lib/engine');
const { Meter, average } = require('../lib/meter');
const { Setup } = require('../lib/setup');
const { capturedFor } = require('../lib/character');

const ITERATIONS = 20000;
const PRESETS = ['prebis_fury', 'prebis_fury_2h'].map(name => path.join(REPO_DIR, 'ui', 'specs', 'warrior', 'dps', 'gear_sets', `${name}.gear.json`));

async function main() {
	const last = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'out', 'last.json'), 'utf8'));
	const data = new GameData();
	const profile = normalizeProfile(last.profile);
	const filters = new Filters(profile, new Sources(data));
	const engine = await Engine.start({ log: console.error });
	process.on('exit', () => engine.stop());
	const pieces = list => SLOTS.map((_, slot) => list[slot]).map(spec => (spec?.id ? { ...data.variant(spec.id, spec.suffix ?? spec.randomSuffix), enchant: spec.enchant?.id ?? spec.enchant ?? 0 } : null));

	for (const result of last.results.filter(({ gear }) => gear)) {
		const setup = new Setup(result.style, data, profile, capturedFor(result.style, null));
		setup.useItems = new Set(data.raw.items.filter(item => item.itemEffects?.some(effect => effect.onUse)).map(item => item.id));
		const meter = new Meter({ engine, setup, seed: 700000001 });
		const winner = pieces(result.gear);
		const own = { useItems: result.slots.filter(({ piece }) => piece?.onUse).map(({ piece }) => piece.id) };
		console.log(`${result.name}: ${average(await meter.values(winner, ITERATIONS, own)).toFixed(1)} DPS`);
		for (const file of [...PRESETS, ...process.argv.slice(2)]) {
			const { equipment, items } = JSON.parse(fs.readFileSync(file, 'utf8'));
			const gear = pieces((equipment ?? { items }).items);
			const style = gear[MAIN_HAND]?.item.handType === HAND.TWO ? 'two_handed' : 'dual_wield';
			if (style !== result.style) continue;
			const out = gear.filter(piece => piece && filters.reasonOut(piece.item)).map(piece => `${piece.name} (${filters.reasonOut(piece.item).toLowerCase()})`);
			// With and without every on-use item named, as the other set may come from a rotation that names its own.
			const options = [{ useItems: [] }, { useItems: gear.filter(piece => piece?.onUse).map(piece => piece.id) }];
			const gains = await Promise.all(options.map(option => meter.gain(winner, gear, ITERATIONS, own, option)));
			const { mean, error } = gains.sort((a, b) => a.mean - b.mean)[0];
			console.log(`  ${mean >= 0 ? '+' : ''}${mean.toFixed(1)} ± ${(2 * error).toFixed(1)} over ${path.basename(file)}${out.length ? `, which has items the filters leave out: ${out.join(', ')}` : ''}`);
		}
	}
	process.exit(0);
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
