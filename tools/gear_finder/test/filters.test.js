'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Filters, normalizeProfile } = require('../lib/filters');
const { Sources } = require('../lib/sources');
const { item, gameData } = require('./support/fixtures');

const ragnaros = { drop: { npcId: 11502, zoneId: 2717 } };
const emperor = { drop: { npcId: 9019, zoneId: 1584 } };
const smith = { crafted: { profession: 2, spellId: 1 } };

const filters = (items, profile) => new Filters(normalizeProfile(profile), new Sources(gameData(items)));
const reason = (subject, profile, options) => filters([subject], profile).reasonOut(subject, options);

test('an item stays while one of its sources is on', () => {
	const both = item({ sources: [ragnaros, smith] });
	assert.equal(reason(both, { sourcesOff: ['raid'] }), null);
	assert.equal(reason(both, { sourcesOff: ['crafted/2'] }), null);
	assert.equal(reason(both, { sourcesOff: ['raid', 'crafted'] }), 'Source');
});

test('a source turns off by kind, by place and by boss', () => {
	const helm = item({ sources: [emperor] });
	for (const key of ['dungeon', 'dungeon/1584', 'dungeon/1584/9019']) assert.equal(reason(helm, { sourcesOff: [key] }), 'Source', key);
	for (const key of ['raid', 'dungeon/2057', 'dungeon/1584/1']) assert.equal(reason(helm, { sourcesOff: [key] }), null, key);
});

test('a quest inside a battleground counts as the battleground', () => {
	const bow = item({ sources: [{ quest: { id: 7181, name: 'The Legend of Korrak', faction: 2, zoneId: 2597 } }] });
	assert.equal(reason(bow, { sourcesOff: ['battleground/alterac'] }), 'Source');
	assert.equal(reason(bow, { sourcesOff: ['quest'] }), null);
});

test('a world boss counts as a raid', () => {
	const cloak = item({ sources: [{ drop: { npcId: 6109, zoneId: 16 } }] });
	assert.equal(reason(cloak, { sourcesOff: ['raid'] }), 'Source');
	assert.equal(reason(cloak, { sourcesOff: ['world'] }), null);
});

test('PvP gear counts as PvP even when a vendor or a reputation sells it', () => {
	const ranked = item({ name: "Warlord's Helm", sources: [{ pvp: {} }, { soldBy: { npcName: 'Quartermaster', zoneId: 1637, faction: 2 } }] });
	assert.equal(reason(ranked, { sourcesOff: ['rank'] }), 'Source');
	assert.equal(reason(ranked, { sourcesOff: ['vendor'] }), null);
	const arathi = item({ name: 'Girdle', sources: [{ pvp: {} }, { rep: { repFactionId: 510, repLevel: 6, factionId: 2 } }, { soldBy: { npcName: 'Vendor', zoneId: 45, faction: 2 } }] });
	assert.equal(reason(arathi, { sourcesOff: ['battleground/arathi'] }), 'Source');
	assert.equal(reason(arathi, { sourcesOff: ['rep', 'vendor', 'rank'] }), null);
	const untagged = item({ sources: [{ soldBy: { npcId: 15127, npcName: 'Samuel Hawke', zoneId: 45, faction: 1 } }] });
	assert.equal(reason(untagged, { race: 'RaceHuman', sourcesOff: ['battleground'] }), 'Source');
});

test('an item with no known source is out until it is owned or the filter is on', () => {
	const mystery = item({ sources: undefined });
	assert.equal(reason(mystery), 'Source');
	assert.equal(reason(mystery, { sourcesOff: [] }), null);
	assert.equal(reason(mystery, { owned: [mystery.id] }), null);
});

test('a ban covers one version, or every version of the name', () => {
	const [first, second] = [item({ name: 'Signet' }), item({ name: 'Signet' })];
	const one = filters([first, second], { bannedItems: [first.id] });
	assert.equal(one.reasonOut(first), 'Banned');
	assert.equal(one.reasonOut(second), null);
	const all = filters([first, second], { bannedNames: ['Signet'] });
	assert.equal(all.reasonOut(first), 'Banned by name');
	assert.equal(all.reasonOut(second), 'Banned by name');
});

test('a ban beats owning or locking the item', () => {
	const helm = item();
	assert.equal(reason(helm, { bannedItems: [helm.id], owned: [helm.id] }), 'Banned');
	assert.equal(reason(helm, { bannedItems: [helm.id] }, { locked: true }), 'Banned');
});

test('a locked item passes every other filter', () => {
	const helm = item({ phase: 2, quality: 1, sources: undefined });
	assert.equal(reason(helm, {}, { locked: true }), null);
});

test('the race decides the faction', () => {
	const alliance = item({ factionRestriction: 1 });
	assert.equal(reason(alliance, { race: 'RaceOrc' }), 'Other faction');
	assert.equal(reason(alliance, { race: 'RaceHuman' }), null);
	const quest = item({ sources: [{ quest: { id: 1, name: 'A quest', faction: 1 } }] });
	assert.equal(reason(quest, { race: 'RaceTroll' }), 'Source');
	assert.equal(reason(quest, { race: 'RaceGnome' }), null);
});

test('phase, item level, quality, weapon type and suffix limits', () => {
	assert.equal(reason(item({ phase: 2 })), 'Later phase');
	assert.equal(reason(item({ phase: 2 }), { maxPhase: 2 }), null);
	assert.equal(reason(item(), { minIlvl: 61 }), 'Item level');
	assert.equal(reason(item(), { maxIlvl: 59 }), 'Item level');
	assert.equal(reason(item({ quality: 2 }), { qualities: [3, 4] }), 'Quality');
	assert.equal(reason(item({ type: 13, weaponType: 9, handType: 2 }), { weaponTypesOff: [9] }), 'Weapon type');
	assert.equal(reason(item({ randomSuffixOptions: [1] }), { randomSuffixes: false }), 'Random suffix');
	assert.equal(reason(item({ classAllowlist: [8] })), 'Other class');
	assert.equal(reason(item({ reqLvl: 70 })), 'Above level 60');
});

test('a trainer-taught enchant is allowed, one from a raid follows the raid filter', () => {
	const checks = filters([], { sourcesOff: ['raid'] });
	assert.equal(checks.enchantAllowed({ effectId: 1, type: 1, phase: 1 }), true);
	assert.equal(checks.enchantAllowed({ effectId: 2, type: 1, phase: 1, sources: [ragnaros] }), false);
	assert.equal(checks.enchantAllowed({ effectId: 3, type: 1, phase: 1, requiredProfession: 3 }), false);
});

test('a Wowhead answer gives an unknown item its source', () => {
	const mystery = item({ sources: undefined });
	const sources = new Sources(gameData([mystery]), new Map([[mystery.id, { found: true, source: [2], sourcemore: [{ z: 2717, ti: 11502, n: 'Ragnaros' }] }]]));
	assert.equal(new Filters(normalizeProfile({ sourcesOff: ['unknown'] }), sources).reasonOut(mystery), null);
	assert.equal(new Filters(normalizeProfile({ sourcesOff: ['raid'] }), sources).reasonOut(mystery), 'Source');
});

test('the source tree counts an item once under each node', () => {
	const items = [item({ sources: [ragnaros, smith] }), item({ sources: [ragnaros] }), item({ sources: undefined })];
	const tree = new Sources(gameData(items)).tree(items);
	assert.deepEqual(
		tree.map(node => [node.key, node.count]),
		[
			['raid', 2],
			['crafted', 1],
			['unknown', 1],
		],
	);
	assert.equal(tree[0].children[0].name, 'Molten Core');
	assert.equal(tree[0].children[0].children[0].name, 'Ragnaros');
});

test('a profile with a value no filter has is refused', () => {
	assert.throws(() => normalizeProfile({ race: 'RaceMurloc' }), /Unknown race/);
	assert.throws(() => normalizeProfile({ styles: [] }), /dual wield/);
});
