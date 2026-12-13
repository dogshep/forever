// The sim's item database: items, random suffixes, enchants, and the trimmed copy each request carries.
'use strict';
const fs = require('fs');
const path = require('path');
const { type } = require('./proto');

const REPO_DIR = path.join(__dirname, '..', '..', '..');

// ItemType, HandType and WeaponType of proto/common.proto.
const ITEM = { HEAD: 1, NECK: 2, SHOULDER: 3, BACK: 4, CHEST: 5, WRIST: 6, HANDS: 7, WAIST: 8, LEGS: 9, FEET: 10, FINGER: 11, TRINKET: 12, WEAPON: 13, RANGED: 14 };
const HAND = { MAIN: 1, ONE: 2, OFF: 3, TWO: 4 };
const WEAPON_TYPES = { 1: 'Axe', 2: 'Dagger', 3: 'Fist', 4: 'Mace', 5: 'Held in off-hand', 6: 'Polearm', 7: 'Shield', 8: 'Staff', 9: 'Sword' };
const RANGED_TYPES = { 1: 'Bow', 2: 'Crossbow', 3: 'Gun', 4: 'Thrown' };

// ItemSlot order, which is the order of an equipment list.
const SLOTS = [
	{ name: 'Head', type: ITEM.HEAD },
	{ name: 'Neck', type: ITEM.NECK },
	{ name: 'Shoulder', type: ITEM.SHOULDER },
	{ name: 'Back', type: ITEM.BACK },
	{ name: 'Chest', type: ITEM.CHEST },
	{ name: 'Wrist', type: ITEM.WRIST },
	{ name: 'Hands', type: ITEM.HANDS },
	{ name: 'Waist', type: ITEM.WAIST },
	{ name: 'Legs', type: ITEM.LEGS },
	{ name: 'Feet', type: ITEM.FEET },
	{ name: 'Ring 1', type: ITEM.FINGER },
	{ name: 'Ring 2', type: ITEM.FINGER },
	{ name: 'Trinket 1', type: ITEM.TRINKET },
	{ name: 'Trinket 2', type: ITEM.TRINKET },
	{ name: 'Main Hand', type: ITEM.WEAPON },
	{ name: 'Off Hand', type: ITEM.WEAPON },
	{ name: 'Ranged', type: ITEM.RANGED },
];
const MAIN_HAND = 14;
const OFF_HAND = 15;

// The Stat indexes a warrior's damage reads, in the order of a variant's stats.
const STATS = [
	{ index: 0, name: 'Strength' },
	{ index: 1, name: 'Agility' },
	{ index: 14, name: 'Attack Power' },
	{ index: 17, name: 'Hit' },
	{ index: 18, name: 'Crit' },
	{ index: 19, name: 'Haste' },
	{ index: 20, name: 'Armor Penetration' },
	{ index: 21, name: 'Expertise' },
	{ index: 37, name: 'Physical Damage' },
	{ index: 5, name: 'Spell Damage' },
	{ index: 7, name: 'Fire Damage' },
	{ index: 12, name: 'Spell Penetration' },
];
// A set bonus can give hit or expertise in percent, which the engine adds to what the rating gives. 10 rating is 1%.
const RATING_PER_PERCENT = 10;
const HIT_PERCENT = 12;
const EXPERTISE_PERCENT = 27;
const HIT = STATS.findIndex(stat => stat.name === 'Hit');
const EXPERTISE = STATS.findIndex(stat => stat.name === 'Expertise');

// AreaType: the places some items give a bonus in.
const AREAS = {
	AreaTypeForestGrassland: 'forests and grassland',
	AreaTypeMountainous: 'mountains',
	AreaTypeSnowy: 'snow',
	AreaTypeDesert: 'deserts',
	AreaTypeSwamp: 'swamps',
	AreaTypeWasteland: 'wastelands',
	AreaTypeHaunted: 'haunted places',
	AreaTypeCavernous: 'caves',
	AreaTypeVolcanic: 'volcanic places',
	AreaTypeStrongholdsCities: 'strongholds and cities',
	AreaTypeDay: 'daylight',
	AreaTypeNight: 'the night',
	AreaTypeWater: 'water',
};
const AREA_NAMES = [null, ...Object.keys(AREAS)];

// ProcRateStatus: what the sim's proc rate for an item rests on.
const GUESSED_PROC_RATE = {
	3: 'Its proc rate is estimated from a few combat logs.',
	4: 'Its proc rate is carried over from Burning Crusade.',
	5: 'Its proc rate is carried over from classic WoW.',
};

// Reads the ids and texts out of one of the generated lists of effects the sim does not model.
function readMissingEffects(file, list) {
	const missing = new Map();
	if (!fs.existsSync(file)) return missing;
	const entries = fs.readFileSync(file, 'utf8').split(`${list} = `)[1]?.split('export const')[0] ?? '';
	for (const [, id, texts] of entries.matchAll(/\[\s*(\d+), \/\/[^\n]*\s*\[([\s\S]*?)\n\t\t\]/g)) {
		missing.set(
			Number(id),
			[...texts.matchAll(/^\s*("(?:[^"\\]|\\.)*"),/gm)].map(match => JSON.parse(match[1])),
		);
	}
	return missing;
}

const pick = (object, fields) => Object.fromEntries(fields.filter(field => object[field] !== undefined).map(field => [field, object[field]]));

class GameData {
	constructor({ dbFile, missingFile } = {}) {
		const raw = JSON.parse(fs.readFileSync(dbFile ?? path.join(REPO_DIR, 'assets', 'database', 'db.json'), 'utf8'));
		this.raw = raw;
		const byId = list => new Map((list ?? []).map(entry => [entry.id, entry]));
		this.items = byId(raw.items);
		this.suffixes = byId(raw.randomSuffixes);
		this.zones = byId(raw.zones);
		this.npcs = byId(raw.npcs);
		this.factions = byId(raw.factions);
		const missing = missingFile ?? path.join(REPO_DIR, 'ui', 'sim', 'constants', 'missing_effects_auto_gen.ts');
		this.missingEffects = readMissingEffects(missing, 'MISSING_ITEM_EFFECTS');
		this.missingEnchantEffects = readMissingEffects(missing, 'MISSING_ENCHANT_EFFECTS');
		this.itemFields = Object.keys(type('SimItem').fields);
		this.enchantFields = Object.keys(type('SimEnchant').fields);
		this.variantCache = new Map();
	}

	zoneName(id) {
		return this.zones.get(id)?.name ?? `Zone ${id}`;
	}

	/** An item's forms: itself, or one for each random suffix it can roll. */
	variants(item) {
		let variants = this.variantCache.get(item.id);
		if (!variants) {
			const suffixes = (item.randomSuffixOptions ?? []).map(id => this.suffixes.get(id)).filter(Boolean);
			variants = suffixes.length ? suffixes.map(suffix => this.#variant(item, suffix)) : [this.#variant(item, null)];
			this.variantCache.set(item.id, variants);
		}
		return variants;
	}

	variant(id, suffix = 0) {
		const item = this.items.get(id);
		if (!item) return undefined;
		const variants = this.variants(item);
		return variants.find(variant => variant.suffix === suffix) ?? variants[0];
	}

	#variant(item, suffix) {
		const scaling = item.scalingOptions?.['0'] ?? {};
		const stats = STATS.map(({ index }) => {
			const rolled = suffix ? Math.floor(((suffix.stats?.[index] ?? 0) * (scaling.randPropPoints ?? 0)) / 10000) : 0;
			return (scaling.stats?.[index] ?? 0) + rolled;
		});
		const damage = ((scaling.weaponDamageMin ?? 0) + (scaling.weaponDamageMax ?? 0)) / 2;
		return {
			key: `${item.id}:${suffix?.id ?? 0}`,
			id: item.id,
			suffix: suffix?.id ?? 0,
			item,
			name: suffix ? `${item.name} ${suffix.name}` : item.name,
			stats,
			ilvl: scaling.ilvl ?? 0,
			damage,
			speed: item.weaponSpeed ?? 0,
			dps: item.weaponSpeed ? damage / item.weaponSpeed : 0,
			// Whether the item does more than its stats say, so only a sim can value it. A set bonus is valued apart.
			special: Boolean(
				item.type === ITEM.WEAPON ||
				item.itemEffects?.length ||
				item.pseudoStats?.some(Boolean) ||
				scaling.weaponSkills?.length ||
				item.mobTypes?.length ||
				item.areaTypes?.length ||
				item.creatureFamilies?.length,
			),
			onUse: Boolean(item.itemEffects?.some(effect => effect.onUse)),
		};
	}

	/** The raids and dungeons whose kind of place is known, raids first, as {id, name, areas}. */
	get instances() {
		const of = kind => this.raw.zones.filter(zone => zone.instanceType === kind && zone.areaTypes?.length && !zone.parentZoneId).sort((a, b) => a.name.localeCompare(b.name));
		return [...of(2), ...of(1)].map(({ id, name, areaTypes }) => ({ id, name, areas: areaTypes.map(area => AREA_NAMES[area]).filter(Boolean) }));
	}

	/** What to know before trusting an item's value in a fight in the areas. */
	warnings(item, areas = []) {
		const warnings = (this.missingEffects.get(item.id) ?? []).map(text => `The sim does not model: ${text}`);
		const guessed = GUESSED_PROC_RATE[item.procRate?.status];
		if (guessed) warnings.push(guessed);
		const places = (item.areaTypes ?? []).map(area => AREA_NAMES[area]).filter(area => areas.includes(area));
		if (places.length) warnings.push(`Part of its worth counts only in ${places.map(area => AREAS[area]).join(' and ')}, where this fight is set.`);
		return warnings;
	}

	/** The enchant row of an effect that goes on the slot. Several rows share an effect id. */
	enchant(effectId, slot) {
		const itemType = SLOTS[slot].type;
		const rows = this.raw.enchants.filter(row => row.effectId === effectId);
		return rows.find(row => row.type === itemType || row.extraTypes?.includes(itemType)) ?? rows[0];
	}

	/**
	 * The database a request carries: `base`, which the setup came with, and every item and enchant of the gear sets.
	 * The engine knows no other items.
	 */
	simDatabase(base, gearSets) {
		const items = new Map((base.items ?? []).map(item => [item.id, item]));
		const enchants = new Map((base.enchants ?? []).map(row => [`${row.effectId}:${row.type ?? 0}`, row]));
		const suffixes = new Map((base.randomSuffixes ?? []).map(row => [row.id, row]));
		const points = new Map((base.itemEffectRandPropPoints ?? []).map(row => [row.ilvl, row]));
		for (const gear of gearSets) {
			gear.forEach((piece, slot) => {
				if (!piece) return;
				const item = this.items.get(piece.id);
				if (!item) throw new Error(`Item ${piece.id} is not in the sim's database`);
				items.set(item.id, pick(item, this.itemFields));
				if (piece.suffix) suffixes.set(piece.suffix, this.suffixes.get(piece.suffix));
				if (piece.enchant) {
					const row = this.enchant(piece.enchant, slot);
					if (!row) throw new Error(`Enchant ${piece.enchant} is not in the sim's database`);
					enchants.set(`${row.effectId}:${row.type}`, pick(row, this.enchantFields));
				}
			});
		}
		for (const row of this.raw.itemEffectRandPropPoints ?? []) points.set(row.ilvl, row);
		return {
			...base,
			items: [...items.values()],
			enchants: [...enchants.values()],
			randomSuffixes: [...suffixes.values()],
			itemEffectRandPropPoints: [...points.values()],
		};
	}
}

module.exports = { GameData, SLOTS, STATS, HIT, EXPERTISE, RATING_PER_PERCENT, HIT_PERCENT, EXPERTISE_PERCENT, ITEM, HAND, WEAPON_TYPES, RANGED_TYPES, MAIN_HAND, OFF_HAND, REPO_DIR };
