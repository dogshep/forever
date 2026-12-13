// Turns a gear set into the requests the engine takes, on top of a captured setup of the sim's site.
'use strict';
const { MAIN_HAND, OFF_HAND } = require('./data');
const { stoneFor } = require('./rules');

const TRINKET_GROUP = 'CD: Trinkets';

class Setup {
	/** @param captured a request of the sim's site. The profile's race and professions replace the ones in it. */
	constructor(style, data, profile, captured) {
		this.style = style;
		this.data = data;
		const { raid, encounter, simOptions } = structuredClone(captured);
		const [player] = raid.parties[0].players;
		player.race = profile.race;
		[player.profession1, player.profession2] = [0, 1].map(index => profile.professions[index] ?? 'ProfessionUnknown');
		if (!profile.professions.includes('Engineering')) delete player.consumables.explosiveId;
		const zone = data.instances.find(({ id }) => id === profile.zone);
		if (zone) Object.assign(encounter, { zoneId: zone.id, areaTypes: zone.areas });
		Object.assign(this, { raid, encounter, simOptions, player });
		this.stats = player.bonusStats?.stats ?? [];
		// On-use items the rotation has to be told to use, added by the search.
		this.useItems = new Set();
	}

	/** The sim's own gear for the style, as pieces. */
	defaultGear() {
		return this.player.equipment.items.map(spec => (spec.id ? { ...this.data.variant(spec.id, spec.randomSuffix), enchant: spec.enchant ?? 0 } : null));
	}

	#rotation(useItems) {
		const { rotation } = this.player;
		if (!useItems.length) return rotation;
		const groups = rotation.groups.map(group =>
			group.name === TRINKET_GROUP
				? { ...group, actions: [...group.actions, ...useItems.map(itemId => ({ action: { castSpell: { spellId: { itemId } } } }))] }
				: group,
		);
		return { ...rotation, groups };
	}

	#player(gear, { bonus, useItems = this.useItems } = {}) {
		const stats = [...this.stats];
		for (const [index, amount] of Object.entries(bonus ?? {})) stats[index] = (stats[index] ?? 0) + amount;
		const worn = new Set(gear.filter(Boolean).map(piece => piece.id));
		const { consumables } = this.player;
		return {
			...this.player,
			equipment: { items: gear.map(piece => (piece ? { id: piece.id, randomSuffix: piece.suffix || undefined, enchant: piece.enchant || undefined } : {})) },
			consumables: { ...consumables, mhImbueId: stoneFor(consumables.mhImbueId, gear[MAIN_HAND]), ohImbueId: stoneFor(consumables.ohImbueId, gear[OFF_HAND]) },
			bonusStats: { ...this.player.bonusStats, stats },
			rotation: this.#rotation([...useItems].filter(id => worn.has(id))),
		};
	}

	#raid(player) {
		const [party, ...others] = this.raid.parties;
		return { ...this.raid, parties: [{ ...party, players: [player] }, ...others] };
	}

	/** A request for the per-iteration damage of `gear`. Iteration i of every set rolls the dice of seed + i. */
	request(gear, { seed, iterations, ...options }) {
		const player = this.#player(gear, options);
		player.database = this.data.simDatabase(this.player.database, [gear]);
		return {
			type: 'SimTypeIndividual',
			raid: this.#raid(player),
			encounter: this.encounter,
			simOptions: { iterations, randomSeed: String(seed), saveAllValues: true, useLabeledRands: true },
		};
	}

	/** The settings file the sim's site imports. What it leaves out, such as the site's own options, stays as it is there. */
	settings(gear) {
		const player = this.#player(gear);
		delete player.database;
		return {
			apiVersion: player.apiVersion,
			raidBuffs: this.raid.buffs,
			debuffs: this.raid.debuffs,
			partyBuffs: this.raid.parties[0].buffs,
			player,
			encounter: this.encounter,
		};
	}
}

module.exports = { Setup };
