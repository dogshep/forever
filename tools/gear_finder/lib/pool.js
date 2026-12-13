// The items and enchants a search may put in each slot.
'use strict';
const { SLOTS, MAIN_HAND, OFF_HAND } = require('./data');
const { fits, enchantFits } = require('./rules');

const RING_2 = 11;
const TRINKET_2 = 13;

/** The slot whose options a slot shares: the second ring and trinket take what the first does. */
const sharedSlot = slot => (slot === RING_2 || slot === TRINKET_2 ? slot - 1 : slot);

/** Whether an enchant does more than its stats say. */
const enchantSpecial = row => Boolean(row.enchantEffects?.length || row.weaponDamage || row.procKind || row.pseudoStats?.some(Boolean));

// Everything about a variant that can change damage or what it is worn with.
function damageKey({ stats, special, damage, speed, item }) {
	const { setId, limitCategory, unique, itemEffects, pseudoStats, weaponType, handType, qualityModifier, mobTypes, areaTypes, creatureFamilies, procRate, spellSchool } = item;
	const effects = special && { itemEffects, pseudoStats, skills: item.scalingOptions[0].weaponSkills, weaponType, handType, damage, speed, qualityModifier, mobTypes, areaTypes, creatureFamilies, procRate, spellSchool };
	return JSON.stringify([stats, setId, limitCategory, Boolean(unique), effects]);
}

const STAMINA = 2;
const stamina = ({ item }) => item.scalingOptions?.['0']?.stats?.[STAMINA] ?? 0;

/**
 * Leaves one variant of those that do the same damage, the one with the most stamina, and notes the others in `twins`
 * by its key. Where two can be worn at once, two unique ones stay.
 */
function withoutTwins(variants, twins, paired) {
	const groups = Map.groupBy(variants, damageKey);
	return [...groups.values()].flatMap(group => {
		group.sort((a, b) => stamina(b) - stamina(a) || b.ilvl - a.ilvl);
		const kept = group.slice(0, paired && (group[0].item.unique || group[0].item.limitCategory) ? 2 : 1);
		for (const variant of kept) twins.set(variant.key, group.filter(other => other !== variant));
		return kept;
	});
}

/**
 * Returns the variants and enchant rows by slot, the twins of each variant by key, the slots the style uses, and what
 * keeps the style from being worn at all. A locked slot has its item alone.
 */
function buildPool({ data, filters, style }) {
	const { profile } = filters;
	const problems = [];
	const slots = SLOTS.map(() => []);
	const used = SLOTS.map((_, slot) => slot).filter(slot => !(style === 'two_handed' && slot === OFF_HAND));
	for (const item of data.items.values()) {
		const places = used.filter(slot => sharedSlot(slot) === slot && fits(item, slot, style));
		if (!places.length || filters.reasonOut(item)) continue;
		for (const slot of places) slots[slot].push(...data.variants(item));
	}
	const twins = new Map();
	for (const slot of used) if (sharedSlot(slot) === slot) slots[slot] = withoutTwins(slots[slot], twins, [RING_2 - 1, TRINKET_2 - 1, MAIN_HAND, OFF_HAND].includes(slot));
	for (const slot of [RING_2, TRINKET_2]) slots[slot] = slots[slot - 1];
	for (const [key, lock] of Object.entries(profile.locks)) {
		const slot = Number(key);
		const variant = data.variant(lock.id, lock.suffix);
		if (!variant) problems.push(`The item locked in ${SLOTS[slot].name} is not in the sim's database`);
		else if (!used.includes(slot)) problems.push(`${variant.name} is locked in ${SLOTS[slot].name}`);
		else if (!fits(variant.item, slot, style)) problems.push(`${variant.name} does not go in ${SLOTS[slot].name}`);
		else if (filters.reasonOut(variant.item, { locked: true })) problems.push(`${variant.name}: ${filters.reasonOut(variant.item, { locked: true })}`);
		else slots[slot] = [variant];
	}
	for (const slot of [MAIN_HAND, OFF_HAND]) if (used.includes(slot) && !slots[slot].length) problems.push(`No weapon is left for ${SLOTS[slot].name}`);
	const enchants = SLOTS.map((_, slot) => {
		const rows = new Map();
		for (const row of data.raw.enchants) {
			const fitsSome = used.includes(slot) && slots[slot].some(variant => enchantFits(row, variant.item, slot));
			if (fitsSome && filters.enchantAllowed(row) && !rows.has(row.effectId)) rows.set(row.effectId, row);
		}
		return [...rows.values()];
	});
	return { slots, enchants, problems, used, twins };
}

module.exports = { buildPool, sharedSlot, enchantSpecial, RING_2, TRINKET_2 };
