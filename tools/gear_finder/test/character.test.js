'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readCharacter, capturedFor } = require('../lib/character');
const { GameData } = require('../lib/data');
const { normalizeProfile } = require('../lib/filters');
const { Setup } = require('../lib/setup');
const { encode, decode, toJson } = require('../lib/proto');
const dualWield = require('../setups/dual_wield.json');
const twoHanded = require('../setups/two_handed.json');

const exported = update => {
	const request = structuredClone(dualWield);
	update(request.raid.parties[0].players[0], request);
	return JSON.stringify(request);
};

test('an export brings its race, professions, talents and buffs', () => {
	const character = readCharacter(
		exported((player, request) => {
			Object.assign(player, { race: 'RaceTroll', profession2: 'Leatherworking', talentsString: '1-2' });
			request.raid.buffs = { windfuryTotem: false };
		}),
	);
	assert.deepEqual([character.style, character.race, character.professions], ['dual_wield', 'RaceTroll', ['Engineering', 'Leatherworking']]);
	const { raid } = capturedFor('dual_wield', character);
	assert.equal(raid.parties[0].players[0].talentsString, '1-2');
	assert.deepEqual(raid.buffs, { windfuryTotem: false });
});

test('the style a character does not play keeps the sim\'s talents and rotation', () => {
	const character = readCharacter(exported(player => Object.assign(player, { talentsString: '1-2', buffs: { battleSquawk: 1 } })));
	const [player] = capturedFor('two_handed', character).raid.parties[0].players;
	const [own] = twoHanded.raid.parties[0].players;
	assert.equal(player.talentsString, own.talentsString);
	assert.deepEqual(player.rotation, own.rotation);
	assert.deepEqual(player.buffs, { battleSquawk: 1 });
});

test('a two-hander in the export makes it two-handed', () => {
	assert.equal(readCharacter(JSON.stringify(twoHanded)).style, 'two_handed');
});

test('text that is no fury export is refused with a reason', () => {
	assert.throws(() => readCharacter('gear'), /Export > CLI/);
	assert.throws(() => readCharacter('{}'), /no character/);
	assert.throws(() => readCharacter(exported(player => Object.assign(player, { class: 'ClassMage' }))), /not a DPS warrior/);
	assert.throws(() => readCharacter(exported(player => Object.assign(player, { rotation: { type: 'TypeAuto' } }))), /no rotation/);
});

test('every field of a request reaches the engine, spelled as the site spells it', () => {
	const data = new GameData();
	const { raid, encounter, simOptions } = dualWield;
	const request = structuredClone({ raid, encounter, simOptions });
	const kept = toJson('RaidSimRequest', decode('RaidSimRequest', encode('RaidSimRequest', request)));
	assert.equal(kept.encounter.executeProportion20, 0.2);
	const lost = (from, to, path = '') =>
		Object.entries(from).flatMap(([key, value]) => {
			if (to?.[key] === undefined) return [`${path}.${key}`];
			return value && typeof value === 'object' ? lost(value, to[key], `${path}.${key}`) : [];
		});
	assert.deepEqual(lost(request, kept), []);
	const settings = new Setup('dual_wield', data, normalizeProfile(), dualWield).settings([]);
	assert.deepEqual([settings.encounter.executeProportion20, settings.encounter.executeProportion35], [0.2, 0.35]);
});

test('the fight moves to the zone picked, and the items it favors say so', () => {
	const data = new GameData();
	const areasOf = zone => new Setup('dual_wield', data, normalizeProfile({ zone }), dualWield).encounter.areaTypes;
	const onyxia = data.instances.find(({ name }) => name === "Onyxia's Lair").id;
	assert.deepEqual(areasOf(0), dualWield.encounter.areaTypes);
	assert.deepEqual(areasOf(onyxia), ['AreaTypeCavernous', 'AreaTypeVolcanic']);
	const rune = data.items.get(19120); // Rune of the Guard Captain
	assert.match(data.warnings(rune, areasOf(0)).join(), /forests and grassland/);
	assert.deepEqual(data.warnings(rune, areasOf(onyxia)), []);
});

test('a request fits the weapon stones and names an on-use item only while it is worn', () => {
	const data = new GameData();
	const setup = new Setup('dual_wield', data, normalizeProfile(), dualWield);
	const gear = setup.defaultGear();
	setup.useItems = new Set([gear[12].id, 99999]);
	const [player] = setup.request(gear, { seed: 1, iterations: 1 }).raid.parties[0].players;
	assert.deepEqual([player.consumables.mhImbueId, player.consumables.ohImbueId], [12643, 12404]);
	const { actions } = player.rotation.groups.find(group => group.name === 'CD: Trinkets');
	assert.deepEqual(actions.at(-1).action.castSpell.spellId, { itemId: gear[12].id });
	assert.equal(setup.request(gear.with(14, null), { seed: 1, iterations: 1 }).raid.parties[0].players[0].consumables.mhImbueId, 0);
});
