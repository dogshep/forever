// Measures gear sets on matched dice: iteration i of every set rolls the same numbers, so the difference between two
// sets shows in far fewer iterations than their damage does.
'use strict';
const { gearKey } = require('./rules');

const BLOCK = 500;

/** Mean and standard error of the per-iteration differences of two runs, over the iterations both have. */
function difference(a, b) {
	const n = Math.min(a.length, b.length);
	let sum = 0;
	let squares = 0;
	for (let i = 0; i < n; i++) {
		const d = a[i] - b[i];
		sum += d;
		squares += d * d;
	}
	const mean = sum / n;
	return { mean, error: n > 1 ? Math.sqrt(Math.max(0, squares / n - mean * mean) / (n - 1)) : Infinity, n };
}

const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

class Meter {
	/** @param samples kept runs by set, which another search on the same setup can hand on. */
	constructor({ engine, setup, signal, seed = 1, samples = new Map(), onIterations = () => {} }) {
		Object.assign(this, { engine, setup, signal, seed, samples, onIterations });
	}

	/** The damage of iterations 0 to n-1 of the set. Iterations already run are not run again. */
	async values(gear, n, options = {}) {
		const useItems = [...(options.useItems ?? this.setup.useItems)].filter(id => gear.some(piece => piece?.id === id)).sort();
		const key = `${this.seed}/${gearKey(gear)}/${JSON.stringify(options.bonus ?? 0)}/${useItems}`;
		let kept = this.samples.get(key);
		if (!kept) this.samples.set(key, (kept = { values: [], pending: Promise.resolve() }));
		const extend = async () => {
			const have = kept.values.length;
			if (have >= n) return;
			const blocks = [];
			for (let from = have; from < n; from += BLOCK) {
				const iterations = Math.min(BLOCK, n - from);
				const request = this.setup.request(gear, { ...options, useItems, seed: this.seed + from, iterations });
				blocks.push(
					this.engine.raidSim(request, { signal: this.signal }).then(player => {
						this.onIterations(iterations);
						return player.dps.allValues;
					}),
				);
			}
			for (const values of await Promise.all(blocks)) for (const value of values) kept.values.push(value);
		};
		kept.pending = kept.pending.catch(() => {}).then(extend);
		await kept.pending;
		return kept.values.length === n ? kept.values : kept.values.slice(0, n);
	}

	/** How much more damage `gear` does than `reference`: {mean, error, n}. */
	async gain(gear, reference, n, options = {}, referenceOptions = {}) {
		const [a, b] = await Promise.all([this.values(gear, n, options), this.values(reference, n, referenceOptions)]);
		return difference(a, b);
	}

	/**
	 * Runs the sets against each other and drops those that fall behind the `keep`th best by more than chance explains.
	 * With `halve` the worse half goes after every round as well, which finds a set near the best quickly among many that
	 * are nearly equal. Ends when one set is left, the sets left are within `tie` of each other, or each has `max`
	 * iterations. With `keep` above 1 the best are there to be measured, so they run on to `max`.
	 * Returns every set, best first, as {gear, tag, mean, n, loss, error}, with the loss against the best.
	 */
	async race(entries, { start = 250, max = 4000, keep = 1, tie = 0.5, halve = false } = {}) {
		const runs = entries.map(entry => ({ ...entry, values: null }));
		let alive = runs;
		for (let n = Math.min(start, max); alive.length; n = Math.min(max, n * 2)) {
			await Promise.all(alive.map(async run => (run.values = await this.values(run.gear, n))));
			for (const run of alive) run.mean = average(run.values);
			alive.sort((a, b) => b.mean - a.mean);
			if (n >= max || (keep === 1 && alive.length === 1)) break;
			const bar = alive[Math.min(keep, alive.length) - 1];
			const most = halve ? Math.max(keep, Math.ceil(alive.length / 2)) : Infinity;
			const next = alive.filter((run, rank) => {
				if (rank < keep) return true;
				if (rank >= most) return false;
				const { mean, error } = difference(bar.values, run.values);
				return mean <= 3 * error + 1e-9;
			});
			const settled = keep === 1 && next.every(run => {
				const { mean, error } = difference(next[0].values, run.values);
				return Math.abs(mean) + 2 * error <= tie;
			});
			alive = next;
			if (settled) break;
		}
		// A set dropped early is ranked by its loss to the winner, as their means cover different iterations. It can look
		// better than the winner on those few, so the winner goes first whatever the others show.
		const winner = alive[0];
		return runs
			.map(run => {
				const { mean: loss, error } = difference(winner.values, run.values);
				return { gear: run.gear, tag: run.tag, mean: run.mean, n: run.values.length, loss, error };
			})
			.sort((a, b) => (b.gear === winner.gear) - (a.gear === winner.gear) || a.loss - b.loss);
	}
}

module.exports = { Meter, difference, average };
