// The user's filters: which items and enchants a search may use.
'use strict';
const { ITEM, SLOTS } = require('./data');
const { PROFESSIONS } = require('./sources');

const MAX_LEVEL = 60;
const WARRIOR = 1;
const HORDE_RACES = { RaceOrc: 'Orc', RaceTroll: 'Troll', RaceTauren: 'Tauren', RaceUndead: 'Undead', RaceWindshaperSkyborne: 'Windshaper Skyborne' };
const ALLIANCE_RACES = { RaceHuman: 'Human', RaceDwarf: 'Dwarf', RaceNightElf: 'Night Elf', RaceGnome: 'Gnome', RaceHighOrderSkyborne: 'High Order Skyborne' };
const STYLES = { dual_wield: 'Dual wield', two_handed: 'Two-handed' };

// Everything a player can get now, with the items of unknown source left out.
const DEFAULT_PROFILE = {
	name: 'Everything obtainable now',
	race: 'RaceOrc',
	professions: ['Engineering', 'Blacksmithing'],
	zone: 0, // where the fight is, or 0 for the place the sim's own setup has
	styles: ['dual_wield', 'two_handed'],
	sourcesOff: ['unknown'],
	maxPhase: 1,
	minIlvl: 0,
	maxIlvl: 0,
	qualities: [2, 3, 4, 5],
	randomSuffixes: true,
	weaponTypesOff: [],
	bannedItems: [],
	bannedNames: [],
	owned: [],
	locks: {},
};

const ids = list => [...new Set((list ?? []).map(Number).filter(id => Number.isInteger(id) && id > 0))];

/** A complete profile from a saved or posted one. Throws on a value no filter has. */
function normalizeProfile(input = {}) {
	const profile = { ...structuredClone(DEFAULT_PROFILE), ...Object.fromEntries(Object.entries(input).filter(([key]) => key in DEFAULT_PROFILE)) };
	if (!(profile.race in HORDE_RACES) && !(profile.race in ALLIANCE_RACES)) throw new Error(`Unknown race ${profile.race}`);
	profile.styles = [...new Set(profile.styles)];
	if (!profile.styles.length || profile.styles.some(style => !(style in STYLES))) throw new Error('Pick dual wield, two-handed, or both');
	profile.professions = [...new Set(profile.professions)].slice(0, 2);
	for (const field of ['zone', 'maxPhase', 'minIlvl', 'maxIlvl']) profile[field] = Number(profile[field]) || 0;
	profile.qualities = profile.qualities.map(Number);
	profile.weaponTypesOff = profile.weaponTypesOff.map(Number);
	for (const field of ['bannedItems', 'owned']) profile[field] = ids(profile[field]);
	profile.bannedNames = [...new Set(profile.bannedNames.map(String))];
	profile.sourcesOff = [...new Set(profile.sourcesOff.map(String))];
	profile.locks = Object.fromEntries(
		Object.entries(profile.locks ?? {})
			.filter(([slot, lock]) => SLOTS[slot] && lock?.id)
			.map(([slot, lock]) => [Number(slot), { id: Number(lock.id), suffix: Number(lock.suffix) || 0 }]),
	);
	return profile;
}

const sideOf = profile => (profile.race in ALLIANCE_RACES ? 1 : 2);

class Filters {
	constructor(profile, sources) {
		this.profile = profile;
		this.sources = sources;
		this.side = sideOf(profile);
		this.off = new Set(profile.sourcesOff);
		this.bannedItems = new Set(profile.bannedItems);
		this.bannedNames = new Set(profile.bannedNames);
		this.owned = new Set(profile.owned);
	}

	#sourceOn({ path, side }) {
		if (side && side !== this.side) return false;
		return !path.some((_, depth) => this.off.has(path.slice(0, depth + 1).join('/')));
	}

	/** The item's sources the filters leave on. */
	openSources(entry) {
		return this.sources.of(entry).filter(source => this.#sourceOn(source));
	}

	/** Why the item is out, or null when the search may use it. `locked` items skip every choice of the user's but a ban. */
	reasonOut(item, { locked = false } = {}) {
		const { profile } = this;
		if (item.classAllowlist?.length && !item.classAllowlist.includes(WARRIOR)) return 'Other class';
		if ((item.reqLvl ?? 0) > MAX_LEVEL) return 'Above level 60';
		if (item.factionRestriction && item.factionRestriction !== this.side) return 'Other faction';
		if (this.bannedItems.has(item.id)) return 'Banned';
		if (this.bannedNames.has(item.name)) return 'Banned by name';
		if (locked || this.owned.has(item.id)) return null;
		if (item.requiredProfession && !this.#hasProfession(item.requiredProfession)) return 'Needs another profession';
		if ((item.phase ?? 1) > profile.maxPhase) return 'Later phase';
		if (!profile.qualities.includes(item.quality ?? 0)) return 'Quality';
		const ilvl = item.scalingOptions?.['0']?.ilvl ?? 0;
		if (ilvl < profile.minIlvl || (profile.maxIlvl && ilvl > profile.maxIlvl)) return 'Item level';
		if (item.type === ITEM.WEAPON && profile.weaponTypesOff.includes(item.weaponType)) return 'Weapon type';
		if (item.randomSuffixOptions?.length && !profile.randomSuffixes) return 'Random suffix';
		if (!this.openSources(item).length) return 'Source';
		return null;
	}

	#hasProfession(id) {
		return this.profile.professions.includes(PROFESSIONS[id]);
	}

	/** Whether the search may use the enchant row. One without a listed source is taught by a trainer. */
	enchantAllowed(row) {
		if (row.classAllowlist?.length && !row.classAllowlist.includes(WARRIOR)) return false;
		if ((row.phase ?? 1) > this.profile.maxPhase) return false;
		if (row.requiredProfession && !this.#hasProfession(row.requiredProfession)) return false;
		return !row.sources?.length || this.openSources(row).length > 0;
	}
}

module.exports = { Filters, normalizeProfile, DEFAULT_PROFILE, HORDE_RACES, ALLIANCE_RACES, STYLES, sideOf };
