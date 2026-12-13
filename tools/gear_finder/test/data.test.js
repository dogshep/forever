'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { GameData, HIT } = require('../lib/data');
const { Sources } = require('../lib/sources');
const { item, gameData } = require('./support/fixtures');

test('a random suffix adds its share of the item\'s points, rounded down', () => {
	const ring = item({ type: 11, randomSuffixOptions: [7], scalingOptions: { 0: { ilvl: 60, randPropPoints: 21, stats: { 17: 3 } } } });
	const stats = [];
	stats[17] = 5266;
	const data = gameData([ring], { randomSuffixes: [{ id: 7, name: 'of Accuracy', stats }] });
	const [variant] = data.variants(ring);
	assert.equal(variant.name, `${ring.name} of Accuracy`);
	assert.equal(variant.stats[HIT], 3 + 11);
});

test('a request carries the items, suffixes and enchants of its sets, and keeps what it came with', () => {
	const [helm, worn] = [item(), item()];
	const data = gameData([helm, worn], { enchants: [{ effectId: 5, type: 1, name: 'Arcanum', stats: [1], icon: 'x' }] });
	const gear = [{ ...data.variant(helm.id), enchant: 5 }];
	const database = data.simDatabase({ items: [{ id: 9 }], consumables: [{ id: 2 }] }, [gear]);
	assert.deepEqual(database.items.map(entry => entry.id), [9, helm.id]);
	assert.equal(database.items[1].sources, undefined);
	assert.deepEqual(database.enchants, [{ effectId: 5, type: 1, name: 'Arcanum', stats: [1] }]);
	assert.deepEqual(database.consumables, [{ id: 2 }]);
});

test('the real database reads whole', () => {
	const data = new GameData();
	const listed = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'ui', 'sim', 'constants', 'missing_effects_auto_gen.ts'), 'utf8');
	const expected = listed.split('MISSING_ENCHANT_EFFECTS')[0].match(/^\t\t\d+, \/\//gm).length;
	assert.equal(data.missingEffects.size, expected);
	assert.ok([...data.missingEffects.values()].every(texts => texts.length > 0));
	const sources = new Sources(data);
	for (const entry of data.items.values()) assert.ok(sources.of(entry).length > 0, entry.name);
	const kinds = sources.tree([...data.items.values()]).map(node => node.key);
	assert.deepEqual(kinds, ['raid', 'dungeon', 'world', 'quest', 'crafted', 'vendor', 'rep', 'battleground', 'rank', 'unknown']);
});
