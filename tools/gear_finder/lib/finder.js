// What the page and the command line share: profiles, the engine, one search at a time and the last result.
'use strict';
const fs = require('fs');
const path = require('path');
const { Filters, normalizeProfile, DEFAULT_PROFILE, HORDE_RACES, ALLIANCE_RACES, STYLES } = require('./filters');
const { PROFESSIONS } = require('./sources');
const { SLOTS, WEAPON_TYPES, ITEM } = require('./data');
const { fits } = require('./rules');
const { search } = require('./search');
const { describeResult } = require('./report');
const { readCharacter } = require('./character');

const RACES = { ...HORDE_RACES, ...ALLIANCE_RACES };
const QUALITIES = { 1: 'Common', 2: 'Uncommon', 3: 'Rare', 4: 'Epic', 5: 'Legendary' };
const USABLE_WEAPONS = [1, 2, 3, 4, 6, 8, 9];
const PROFILE_NAME = /^[\w '().,+&-]{1,60}$/;
const MOST_MATCHES = 40;

class Finder {
	#engine = null;
	#samples = new Map();
	#starts = {};
	#job = null;

	constructor({ data, sources, wowhead, version, directory, startEngine, update }) {
		Object.assign(this, { data, sources, wowhead, version, startEngine, update });
		this.profileDir = path.join(directory, 'profiles');
		this.resultFile = path.join(directory, 'out', 'last.json');
		this.character = null;
		this.last = fs.existsSync(this.resultFile) ? JSON.parse(fs.readFileSync(this.resultFile, 'utf8')) : null;
		// The items a warrior can wear at all, which the source counts and the item search cover.
		this.wearable = [...data.items.values()].filter(
			item => (!item.classAllowlist?.length || item.classAllowlist.includes(1)) && SLOTS.some((_, slot) => fits(item, slot, 'dual_wield') || fits(item, slot, 'two_handed')),
		);
	}

	close() {
		this.#engine?.stop();
		this.#engine = null;
	}

	// --- Profiles ---

	#profileFile(name) {
		if (!PROFILE_NAME.test(name)) throw new Error('A profile name has letters, digits, spaces and simple punctuation, 60 at most');
		return path.join(this.profileDir, `${name}.json`);
	}

	profiles() {
		if (!fs.existsSync(this.profileDir)) return [];
		return fs
			.readdirSync(this.profileDir)
			.filter(file => file.endsWith('.json'))
			.map(file => file.slice(0, -5))
			.sort((a, b) => a.localeCompare(b));
	}

	loadProfile(name) {
		const file = this.#profileFile(name);
		if (!fs.existsSync(file)) throw new Error(`There is no profile "${name}". Saved profiles: ${this.profiles().join(', ') || 'none'}`);
		return normalizeProfile(JSON.parse(fs.readFileSync(file, 'utf8')));
	}

	saveProfile(name, profile) {
		const file = this.#profileFile(name);
		fs.mkdirSync(this.profileDir, { recursive: true });
		fs.writeFileSync(file, `${JSON.stringify({ ...normalizeProfile(profile), name }, null, '\t')}\n`);
	}

	deleteProfile(name) {
		fs.rmSync(this.#profileFile(name), { force: true });
	}

	// --- What the page shows ---

	state() {
		return {
			version: this.version,
			defaults: DEFAULT_PROFILE,
			profiles: this.profiles(),
			races: RACES,
			hordeRaces: Object.keys(HORDE_RACES),
			professions: Object.values(PROFESSIONS),
			weaponTypes: Object.fromEntries(USABLE_WEAPONS.map(type => [type, WEAPON_TYPES[type]])),
			qualities: QUALITIES,
			styles: STYLES,
			slots: SLOTS.map(({ name }) => name),
			zones: this.data.instances.map(({ id, name }) => [id, name]),
			character: this.character && { race: RACES[this.character.race], style: STYLES[this.character.style] },
			last: this.last,
			running: Boolean(this.#job),
		};
	}

	/** The source tree for the profile's other filters, how many items it leaves, and how many Wowhead could place. */
	sourceTree(input) {
		const profile = normalizeProfile(input);
		const open = new Filters({ ...profile, sourcesOff: [], bannedItems: [], bannedNames: [], owned: [] }, this.sources);
		const items = this.wearable.filter(item => !open.reasonOut(item));
		const filters = new Filters(profile, this.sources);
		return {
			tree: this.sources.tree(items, open.side),
			allowed: this.wearable.filter(item => !filters.reasonOut(item)).length,
			total: this.wearable.length,
			unknown: items.filter(item => this.sources.of(item)[0].path[0] === 'unknown' && !this.wowhead.results.has(item.id)).length,
		};
	}

	#summary(item, filters) {
		const slot = SLOTS.findIndex((_, at) => fits(item, at, 'dual_wield') || fits(item, at, 'two_handed'));
		return {
			id: item.id,
			name: item.name,
			icon: item.icon,
			quality: item.quality ?? 0,
			ilvl: item.scalingOptions?.['0']?.ilvl ?? 0,
			slots: SLOTS.map((_, at) => at).filter(at => fits(item, at, 'dual_wield') || fits(item, at, 'two_handed')),
			slotName: item.type === ITEM.WEAPON ? (WEAPON_TYPES[item.weaponType] ?? 'Weapon') : SLOTS[slot].name.replace(/ \d$/, ''),
			sources: [...new Set(this.sources.of(item).map(source => source.label))],
			suffixes: (item.randomSuffixOptions ?? []).map(id => ({ id, name: this.data.suffixes.get(id)?.name })).filter(suffix => suffix.name),
			out: filters.reasonOut(item),
		};
	}

	/** The items whose name has every word of the text. */
	findItems(text, input) {
		const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
		if (!words.length) return [];
		const filters = new Filters(normalizeProfile(input), this.sources);
		const found = this.wearable.filter(item => words.every(word => item.name.toLowerCase().includes(word)));
		const starts = item => Number(item.name.toLowerCase().startsWith(words[0]));
		return found
			.sort((a, b) => starts(b) - starts(a) || (b.quality ?? 0) - (a.quality ?? 0) || (b.reqLvl ?? 0) - (a.reqLvl ?? 0))
			.slice(0, MOST_MATCHES)
			.map(item => this.#summary(item, filters));
	}

	itemsById(ids, input) {
		const filters = new Filters(normalizeProfile(input), this.sources);
		return ids.map(id => this.data.items.get(Number(id))).filter(item => item && this.wearable.includes(item)).map(item => this.#summary(item, filters));
	}

	// --- Character ---

	importCharacter(text) {
		this.character = readCharacter(text);
		this.#samples.clear();
		this.#starts = {};
		const { race, professions, style } = this.character;
		return { race, professions, style };
	}

	clearCharacter() {
		this.character = null;
		this.#samples.clear();
		this.#starts = {};
	}

	// --- Searching ---

	async #getEngine(log) {
		if (this.#engine?.running) return this.#engine;
		return (this.#engine = await this.startEngine({ log }));
	}

	stop() {
		this.#job?.abort();
	}

	async run({ profile: input, mode = 'quick', onProgress = () => {} }) {
		if (this.#job) throw new Error('A search is already running');
		const job = (this.#job = new AbortController());
		try {
			const profile = normalizeProfile(input);
			onProgress({ stage: 'Starting the sim engine' });
			const engine = await this.#getEngine(stage => onProgress({ stage }));
			const result = await search({
				engine,
				data: this.data,
				sources: this.sources,
				profile,
				mode,
				character: this.character,
				starts: this.#starts,
				samples: this.#samples,
				signal: job.signal,
				onProgress: progress => onProgress({ ...progress, styleName: STYLES[progress.style] }),
			});
			for (const { style, gear } of result.results) if (gear) this.#starts[style] = gear;
			const filters = new Filters(profile, this.sources);
			const report = {
				...result,
				finished: new Date().toISOString(),
				character: this.character ? 'imported' : 'default',
				results: result.results.map(found => describeResult(found, { data: this.data, filters })),
			};
			this.last = report;
			fs.mkdirSync(path.dirname(this.resultFile), { recursive: true });
			fs.writeFileSync(this.resultFile, JSON.stringify(report));
			return report;
		} finally {
			this.#job = null;
		}
	}

	async updateSim(onStage) {
		if (this.#job) throw new Error('Stop the search first');
		const { version, updated } = await this.update(onStage);
		return { message: updated ? `Sim ${version} is ready. Stop the gear finder and start it again to use it.` : `${version} is the newest sim.` };
	}

	/** Asks Wowhead where the items without a source come from, by item id alone. */
	async lookUpSources(input, onProgress) {
		const open = new Filters({ ...normalizeProfile(input), sourcesOff: [], bannedItems: [], bannedNames: [], owned: [] }, this.sources);
		const ids = this.wearable.filter(item => !open.reasonOut(item) && this.sources.of(item)[0].path[0] === 'unknown').map(item => item.id);
		const { looked, failures } = await this.wowhead.lookup(ids, onProgress);
		this.sources.setWowhead(this.wowhead.results);
		const found = ids.filter(id => this.sources.of(this.data.items.get(id))[0].path[0] !== 'unknown').length;
		return { looked, failures, found };
	}
}

module.exports = { Finder };
