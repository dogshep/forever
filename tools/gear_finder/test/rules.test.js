'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fits, enchantFits, illegal, stoneFor, gearKey } = require('../lib/rules');
const { item, gameData } = require('./support/fixtures');

const MAIN_HAND = 14;
const OFF_HAND = 15;
const sword = (handType, fields = {}) => item({ type: 13, weaponType: 9, handType, armorType: undefined, ...fields });
const set = pieces => {
	const data = gameData(Object.values(pieces));
	const gear = new Array(17).fill(null);
	for (const [slot, piece] of Object.entries(pieces)) gear[slot] = data.variant(piece.id);
	return gear;
};

test('weapons go in the hands their hand type names', () => {
	const [main, one, off, two] = [1, 2, 3, 4].map(handType => sword(handType));
	assert.deepEqual([main, one, off, two].map(weapon => fits(weapon, MAIN_HAND, 'dual_wield')), [true, true, false, false]);
	assert.deepEqual([main, one, off, two].map(weapon => fits(weapon, OFF_HAND, 'dual_wield')), [false, true, true, false]);
	assert.deepEqual([main, one, off, two].map(weapon => fits(weapon, MAIN_HAND, 'two_handed')), [false, false, false, true]);
	assert.equal(fits(two, OFF_HAND, 'two_handed'), false);
});

test('shields, held off-hands and wands fit no fury slot', () => {
	assert.equal(fits(item({ type: 13, weaponType: 7, handType: 3 }), OFF_HAND, 'dual_wield'), false);
	assert.equal(fits(item({ type: 13, weaponType: 5, handType: 3 }), OFF_HAND, 'dual_wield'), false);
	assert.equal(fits(item({ type: 14, rangedWeaponType: 5 }), 16, 'dual_wield'), false);
});

test('a unique item is worn once, another twice', () => {
	const [unique, plain] = [item({ type: 11, unique: true }), item({ type: 11 })];
	assert.match(illegal(set({ 10: unique, 11: unique }), 'dual_wield'), /unique/);
	assert.equal(illegal(set({ 10: plain, 11: plain }), 'dual_wield'), null);
	const blade = sword(2, { unique: true });
	assert.match(illegal(set({ 14: blade, 15: blade }), 'dual_wield'), /unique/);
});

test('one item of a limit category is worn, across slots too', () => {
	const [legs, hands, other] = [item({ type: 9, limitCategory: 708 }), item({ type: 7, limitCategory: 708 }), item({ type: 7, limitCategory: 709 })];
	assert.match(illegal(set({ 8: legs, 6: hands }), 'dual_wield'), /Only one/);
	assert.equal(illegal(set({ 8: legs, 6: other }), 'dual_wield'), null);
});

test('enchants go on the items they fit', () => {
	const row = (type, enchantType = 0, extraTypes = []) => ({ type, enchantType, extraTypes });
	assert.equal(enchantFits(row(13, 1), sword(2), MAIN_HAND), false);
	assert.equal(enchantFits(row(13, 1), sword(4), MAIN_HAND), true);
	assert.equal(enchantFits(row(13, 2), sword(2), OFF_HAND), false);
	assert.equal(enchantFits(row(5, 0, [7, 9]), item({ type: 9 }), 8), true);
	assert.equal(enchantFits(row(14), item({ type: 14, rangedWeaponType: 4 }), 16), false);
	assert.equal(enchantFits(row(14), item({ type: 14, rangedWeaponType: 3 }), 16), true);
});

test('a weapon stone follows the weapon it goes on', () => {
	const [blade, mace] = [{ item: sword(2) }, { item: sword(2, { weaponType: 4 }) }];
	assert.equal(stoneFor(12643, blade), 12404);
	assert.equal(stoneFor(12404, mace), 12643);
	assert.equal(stoneFor(12404, null), 0);
	assert.equal(stoneFor(20749, mace), 20749);
});

test('a set has one key whatever order its rings are in', () => {
	const [first, second] = [item({ type: 11 }), item({ type: 11 })];
	assert.equal(gearKey(set({ 10: first, 11: second })), gearKey(set({ 10: second, 11: first })));
});
