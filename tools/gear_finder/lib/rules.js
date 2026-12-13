// What a warrior can wear at once.
'use strict';
const { ITEM, HAND, SLOTS, MAIN_HAND, OFF_HAND } = require('./data');

const PLATE = 4;
const SHIELD = 7;
const HELD = 5;
const DENSE_SHARPENING_STONE = 12404;
const DENSE_WEIGHTSTONE = 12643;
const SHARP = [1, 2, 6, 9]; // Axe, Dagger, Polearm, Sword
const BLUNT = [3, 4, 8]; // Fist, Mace, Staff
const RANGED_WEAPONS = [1, 2, 3, 4]; // Bow, Crossbow, Gun, Thrown
const SCOPED = [1, 2, 3];

/** Whether the item goes in the slot of a fury warrior of the style. A two-hander leaves the off hand empty. */
function fits(item, slot, style) {
	if (item.type !== SLOTS[slot].type) return false;
	if (item.type === ITEM.RANGED) return RANGED_WEAPONS.includes(item.rangedWeaponType);
	if (item.type !== ITEM.WEAPON) return (item.armorType ?? 0) <= PLATE;
	if (item.weaponType === SHIELD || item.weaponType === HELD || !item.weaponType) return false;
	if (style === 'two_handed') return slot === MAIN_HAND && item.handType === HAND.TWO;
	return item.handType === HAND.ONE || item.handType === (slot === MAIN_HAND ? HAND.MAIN : HAND.OFF);
}

/** Whether the enchant row goes on the item in the slot. Follows sim/core/itemfit. */
function enchantFits(row, item, slot) {
	const itemType = SLOTS[slot].type;
	if (row.type !== itemType && !row.extraTypes?.includes(itemType)) return false;
	const kind = row.enchantType ?? 0;
	if (kind === 1 && item.handType !== HAND.TWO) return false;
	if (kind === 4 && item.weaponType !== 8) return false;
	if (kind === 2 || kind === 5) return false; // Shields and held off-hands.
	return itemType !== ITEM.RANGED || SCOPED.includes(item.rangedWeaponType);
}

/** Why two pieces cannot be worn together, or null. */
function conflict(a, b) {
	if (a.id === b.id && a.item.unique) return `${a.item.name} is unique`;
	if (a.item.limitCategory && a.item.limitCategory === b.item.limitCategory) return `Only one of ${a.item.name} and ${b.item.name} can be worn`;
	return null;
}

/** Why a set cannot be worn, or null. A set is a list of pieces by slot, null where a slot is empty. */
function illegal(gear, style) {
	for (let slot = 0; slot < SLOTS.length; slot++) {
		const piece = gear[slot];
		if (!piece) continue;
		if (!fits(piece.item, slot, style)) return `${piece.name} does not go in ${SLOTS[slot].name}`;
		for (let other = slot + 1; other < SLOTS.length; other++) {
			const reason = gear[other] && conflict(piece, gear[other]);
			if (reason) return reason;
		}
	}
	if (style === 'two_handed' && gear[OFF_HAND]) return 'A two-hander leaves no off hand';
	return null;
}

/** The weapon stone that goes on a weapon in place of `imbue`. Any other imbue stays. Follows sim/core/bulk/weapons.go. */
function stoneFor(imbue, piece) {
	if (imbue !== DENSE_SHARPENING_STONE && imbue !== DENSE_WEIGHTSTONE) return imbue;
	if (SHARP.includes(piece?.item.weaponType)) return DENSE_SHARPENING_STONE;
	return BLUNT.includes(piece?.item.weaponType) ? DENSE_WEIGHTSTONE : 0;
}

/** One name for a set whatever order its rings and trinkets are in. */
function gearKey(gear) {
	const keys = gear.map(piece => (piece ? `${piece.id}:${piece.suffix}:${piece.enchant ?? 0}` : '-'));
	for (const slot of [10, 12]) if (keys[slot] > keys[slot + 1]) [keys[slot], keys[slot + 1]] = [keys[slot + 1], keys[slot]];
	return keys.join('|');
}

module.exports = { fits, enchantFits, conflict, illegal, stoneFor, gearKey };
