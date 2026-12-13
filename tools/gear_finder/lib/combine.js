// Builds the best full sets out of valued options: one option from each group, scored by the sum of their values, the
// worth of their total hit and expertise, and the set bonuses they complete.
'use strict';

/** A curve through points {x, y} sorted by x. Past either end it goes on at the slope it ends with. */
function curve(points) {
	if (points.length < 2) return () => points[0]?.y ?? 0;
	return x => {
		let next = points.findIndex(point => point.x >= x);
		next = next < 0 ? points.length - 1 : Math.max(1, next);
		const [a, b] = [points[next - 1], points[next]];
		return a.y + ((x - a.x) * (b.y - a.y)) / (b.x - a.x);
	};
}

const bonusesAt = (set, count) => set.bonuses.filter(bonus => count >= bonus.count);

/**
 * Drops an option when `depth` others beat it in value, hit and expertise without taking a limited item or giving up a
 * set piece it has.
 */
function prune(options, depth) {
	const sorted = [...options].sort((a, b) => b.value - a.value || b.hit - a.hit || b.expertise - a.expertise);
	const kept = [];
	for (const option of sorted) {
		let better = 0;
		for (const other of kept) {
			if (other.hit < option.hit || other.expertise < option.expertise) continue;
			if (!other.limits.every(limit => option.limits.includes(limit))) continue;
			if (!option.sets.every(set => other.sets.includes(set))) continue;
			if (++better >= depth) break;
		}
		if (better < depth) kept.push(option);
	}
	return kept;
}

// Entries with the same set counts and limits, at most `depth` for each total of hit and expertise.
class Bucket {
	constructor(counts, limits) {
		this.counts = counts;
		this.limits = limits;
		this.byStats = new Map();
	}

	add(entry, depth) {
		const key = entry.hit * 4096 + entry.expertise;
		const list = this.byStats.get(key);
		if (!list) {
			this.byStats.set(key, [entry]);
		} else if (list.length < depth || entry.value > list[list.length - 1].value) {
			let at = list.length;
			while (at > 0 && list[at - 1].value < entry.value) at--;
			list.splice(at, 0, entry);
			if (list.length > depth) list.pop();
		}
	}
}

// Leaves the best `beam` partial sets of all buckets at each of the slopes the curves have, so neither the low-hit nor
// the high-hit builds drop out. A set bonus on the way counts for the share of its pieces that are in.
function trim(buckets, beam, slopes, credit) {
	const all = [...buckets.values()].map(bucket => ({ bucket, entries: [...bucket.byStats.values()].flat() }));
	const count = all.reduce((sum, { entries }) => sum + entries.length, 0);
	if (count <= beam * slopes.length) return all;
	const scores = new Float64Array(count);
	const bars = slopes.map(([hit, expertise]) => {
		let at = 0;
		for (const { bucket, entries } of all) {
			const extra = credit(bucket.counts);
			for (const entry of entries) scores[at++] = entry.value + entry.hit * hit + entry.expertise * expertise + extra;
		}
		return scores.sort()[count - beam];
	});
	return all.map(({ bucket, entries }) => {
		const extra = credit(bucket.counts);
		return { bucket, entries: entries.filter(entry => slopes.some(([hit, expertise], index) => entry.value + entry.hit * hit + entry.expertise * expertise + extra >= bars[index])) };
	});
}

const slopesOf = points => {
	const slopes = points.slice(1).map((point, i) => (point.y - points[i].y) / (point.x - points[i].x));
	return slopes.length ? [Math.min(...slopes), Math.max(...slopes)] : [0, 0];
};

/**
 * @param groups lists of options {value, hit, expertise, sets: [set id...], limits: [id...], pieces}
 * @param sets {id: {bonuses: [{count, value, hit, expertise}]}}, the bonuses worth counting
 * @param hit, expertise curve points {x, y}
 * Returns up to `top` sets, best first, as {score, options}. The first `depth` are the best there are, unless `beam`,
 * the number of partial sets kept after each group, cut one off.
 */
function combine(groups, { sets = {}, hit = [], expertise = [], top = 100, beam = 6000, depth = 8 } = {}) {
	const setIds = Object.keys(sets);
	const limitGroups = new Map();
	groups.forEach((options, index) => {
		for (const option of options) for (const limit of option.limits) limitGroups.set(limit, (limitGroups.get(limit) ?? new Set()).add(index));
	});
	const limitBit = new Map([...limitGroups].filter(([, where]) => where.size > 1).map(([limit], index) => [limit, 1 << index]));
	const prepared = groups.map(options =>
		options.map(option => ({
			...option,
			option,
			adds: setIds.map(id => option.sets.filter(set => String(set) === id).length),
			mask: option.limits.reduce((mask, limit) => mask | (limitBit.get(limit) ?? 0), 0),
		})),
	);
	// The most pieces of each set the groups after an index can still add.
	const ahead = prepared.map((_, index) => setIds.map((_, set) => prepared.slice(index + 1).reduce((sum, options) => sum + Math.max(0, ...options.map(option => option.adds[set])), 0)));
	const [lowHit, highHit] = slopesOf(hit);
	const [lowExpertise, highExpertise] = slopesOf(expertise);
	const slopes = [
		[lowHit, lowExpertise],
		[(lowHit + highHit) / 2, (lowExpertise + highExpertise) / 2],
		[highHit, highExpertise],
	];

	// Counts that can no longer reach a further bonus are the same as the last bonus they reached.
	const settle = (count, set, index) => {
		const counts = sets[setIds[set]].bonuses.map(bonus => bonus.count);
		const reached = Math.max(0, ...counts.filter(needed => needed <= count));
		return counts.some(needed => needed > count && needed <= count + ahead[index][set]) ? count : reached;
	};

	const credit = counts =>
		counts.reduce((sum, count, set) => {
			const { bonuses } = sets[setIds[set]];
			const worth = reached => bonusesAt({ bonuses }, reached).reduce((all, bonus) => all + bonus.value + (bonus.hit ?? 0) * highHit + (bonus.expertise ?? 0) * highExpertise, 0);
			return sum + Math.max(worth(count), ...bonuses.filter(bonus => bonus.count > count).map(bonus => (worth(bonus.count) * count) / bonus.count));
		}, 0);

	let buckets = new Map([['', new Bucket(setIds.map(() => 0), 0)]]);
	buckets.get('').add({ value: 0, hit: 0, expertise: 0, parent: null, option: null }, depth);
	prepared.forEach((options, index) => {
		const next = new Map();
		for (const { bucket, entries } of trim(buckets, beam, slopes, credit)) {
			if (!entries.length) continue;
			const targets = new Map();
			for (const option of options) {
				if (bucket.limits & option.mask) continue;
				const signature = `${option.adds}/${option.mask}`;
				let target = targets.get(signature);
				if (!target) {
					const counts = bucket.counts.map((count, set) => settle(count + option.adds[set], set, index));
					const limits = bucket.limits | option.mask;
					const key = `${counts}/${limits}`;
					if (!next.has(key)) next.set(key, new Bucket(counts, limits));
					targets.set(signature, (target = next.get(key)));
				}
				for (const entry of entries) {
					target.add({ value: entry.value + option.value, hit: entry.hit + option.hit, expertise: entry.expertise + option.expertise, parent: entry, option: option.option }, depth);
				}
			}
		}
		buckets = next;
	});

	const [hitWorth, expertiseWorth] = [curve(hit), curve(expertise)];
	const finished = [];
	for (const bucket of buckets.values()) {
		const bonuses = setIds.flatMap((id, set) => bonusesAt(sets[id], bucket.counts[set]));
		const total = field => bonuses.reduce((sum, bonus) => sum + (bonus[field] ?? 0), 0);
		const [value, bonusHit, bonusExpertise] = [total('value'), total('hit'), total('expertise')];
		for (const entry of [...bucket.byStats.values()].flat()) {
			finished.push({ score: entry.value + value + hitWorth(entry.hit + bonusHit) + expertiseWorth(entry.expertise + bonusExpertise), entry });
		}
	}
	finished.sort((a, b) => b.score - a.score);
	return finished.slice(0, top).map(({ score, entry }) => {
		const options = [];
		for (let at = entry; at.parent; at = at.parent) options.unshift(at.option);
		return { score, options };
	});
}

module.exports = { combine, curve, prune, bonusesAt };
