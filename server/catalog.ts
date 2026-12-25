import type { AllergensInput, MenuOrder } from './admin-contracts.js';
import { sql, transaction } from './db.js';
import { ApiError } from './feature-types.js';
import { linkMedia } from './media.js';
import type { Option, OptionGroup } from './options.js';
import { berlinParts, isCategoryOpen, type MenuCategory } from './promotions.js';
import { moveCategory } from './shop-promotions.js';
import { tenantId } from './tenant.js';

type Stock = { available?: unknown; back_at?: Date | string | null };
/** A sold-out dish or option comes back by itself once its return time has passed. */
export const inStock = (row: Stock, at = new Date()) =>
  Boolean(row.available) || (!!row.back_at && +new Date(row.back_at) <= +at);

/** The shop's option groups with their options. Sold-out options stay listed, marked `soldOut`. */
export async function loadOptionGroups(at = new Date()): Promise<Map<string, OptionGroup>> {
  const groups =
    await sql`SELECT id,name,min_select AS "minSelect",max_select AS "maxSelect" FROM option_groups WHERE tenant_id=${tenantId()} ORDER BY position,name`;
  const options =
    await sql`SELECT o.id,o.group_id AS "groupId",o.name,o.price_cents,o.available,o.back_at FROM options o JOIN option_groups g ON g.id=o.group_id WHERE g.tenant_id=${tenantId()} ORDER BY o.position,o.name`;
  const map = new Map<string, OptionGroup>();
  for (const g of groups)
    map.set(g.id, { id: g.id, name: g.name, minSelect: Number(g.minSelect), maxSelect: Number(g.maxSelect), options: [] });
  for (const o of options) {
    const option: Option = { id: o.id, name: o.name, price_cents: Number(o.price_cents) };
    if (!inStock(o, at)) {
      option.soldOut = true;
      if (o.back_at) option.backAt = new Date(o.back_at).toISOString();
    }
    map.get(o.groupId)?.options.push(option);
  }
  return map;
}

export async function itemGroupIds(): Promise<Map<string, string[]>> {
  const links = await sql`SELECT item_id AS "itemId",group_id AS "groupId" FROM item_option_groups ORDER BY position`;
  const map = new Map<string, string[]>();
  for (const { itemId, groupId } of links) map.set(itemId, [...(map.get(itemId) ?? []), groupId]);
  return map;
}

export async function itemGroups(at = new Date()): Promise<Map<string, OptionGroup[]>> {
  const groups = await loadOptionGroups(at);
  const map = new Map<string, OptionGroup[]>();
  for (const [item, ids] of await itemGroupIds())
    map.set(item, ids.flatMap((id) => groups.get(id) ?? []));
  return map;
}

/** False when a mandatory choice cannot be made any more because its options are sold out. */
export const choosable = (groups: OptionGroup[]) =>
  groups.every((g) => g.options.filter((o) => !o.soldOut).length >= g.minSelect);

export async function setItemGroups(itemId: string, groupIds: string[]): Promise<void> {
  const own = await loadOptionGroups();
  // A group of another shop would silently show up nowhere; refuse it instead.
  if (groupIds.some((id) => !own.has(id))) throw new ApiError(400, 'Invalid option group');
  await sql`DELETE FROM item_option_groups WHERE item_id=${itemId}`;
  for (const [position, groupId] of [...new Set(groupIds)].entries())
    await sql`INSERT INTO item_option_groups(item_id,group_id,position) VALUES(${itemId},${groupId},${position})`;
}

/** Where a new dish goes: behind the others of its category. */
export async function lastPlace(category: string): Promise<number> {
  const [{ last }] = await sql`SELECT MAX(position) AS last FROM menu_items WHERE category=${category} AND tenant_id=${tenantId()}`;
  return Number(last ?? 0) + 1;
}

/** Saves the order the owner arranged. False when the list is not the whole one any more, say because another phone added a dish. */
export async function saveMenuOrder(input: MenuOrder): Promise<boolean> {
  return transaction(async () => {
    const dishes = 'items' in input;
    const wanted = dishes ? input.items : input.categories;
    const rows: { key: string }[] = dishes
      ? await sql`SELECT id AS key FROM menu_items WHERE category=${input.category} AND tenant_id=${tenantId()}`
      : await sql`SELECT name AS key FROM menu_categories WHERE tenant_id=${tenantId()}`;
    const known = new Set(rows.map((r) => r.key));
    if (wanted.length !== known.size || new Set(wanted).size !== wanted.length || wanted.some((key) => !known.has(key))) return false;
    for (const [index, key] of wanted.entries())
      if (dishes) await sql`UPDATE menu_items SET position=${index + 1} WHERE id=${key} AND tenant_id=${tenantId()}`;
      else await sql`UPDATE menu_categories SET position=${index + 1} WHERE name=${key} AND tenant_id=${tenantId()}`;
    return true;
  });
}

/** Removes a dish for good. Past orders keep their own copy of its name and price. */
export async function deleteDish(id: string): Promise<boolean> {
  return transaction(async () => {
    if (!(await sql`SELECT 1 FROM menu_items WHERE id=${id} AND tenant_id=${tenantId()}`).length) return false;
    await sql`DELETE FROM item_option_groups WHERE item_id=${id}`;
    await linkMedia('menu', id, []);
    await sql`DELETE FROM menu_items WHERE id=${id} AND tenant_id=${tenantId()}`;
    return true;
  });
}

const hasCategory = async (name: string) =>
  (await sql`SELECT 1 FROM menu_categories WHERE name=${name} AND tenant_id=${tenantId()}`).length > 0;

/** Dishes point to their category by name, so both change together. */
export async function renameCategory(name: string, newName: string): Promise<'ok' | 'missing' | 'taken'> {
  return transaction(async () => {
    if (!(await hasCategory(name))) return 'missing';
    if (name === newName) return 'ok';
    if (await hasCategory(newName)) return 'taken';
    await sql`UPDATE menu_categories SET name=${newName} WHERE name=${name} AND tenant_id=${tenantId()}`;
    await sql`UPDATE menu_items SET category=${newName} WHERE category=${name} AND tenant_id=${tenantId()}`;
    await moveCategory(name, newName);
    return 'ok';
  });
}

/** Only an empty category can go: its dishes would otherwise be left without one and vanish from the menu. */
export async function deleteCategory(name: string): Promise<'ok' | 'missing' | 'not-empty'> {
  return transaction(async () => {
    if (!(await hasCategory(name))) return 'missing';
    if ((await sql`SELECT 1 FROM menu_items WHERE category=${name} AND tenant_id=${tenantId()} LIMIT 1`).length) return 'not-empty';
    await sql`DELETE FROM menu_categories WHERE name=${name} AND tenant_id=${tenantId()}`;
    await moveCategory(name, null);
    return 'ok';
  });
}

/** What the owner states about these dishes; null takes it back. False when one of them is not a dish of this shop. */
export async function saveAllergens({ ids, allergens }: AllergensInput): Promise<boolean> {
  return transaction(async () => {
    const dishes = [...new Set(ids)];
    const list = JSON.stringify(dishes); // one value, however many dishes: a query takes 100 at most
    const [{ own }] = await sql`SELECT COUNT(*) AS own FROM menu_items WHERE tenant_id=${tenantId()} AND id IN (SELECT value FROM json_each(${list}))`;
    if (Number(own) !== dishes.length) return false;
    await sql`UPDATE menu_items SET allergens=${allergens && JSON.stringify(allergens)} WHERE tenant_id=${tenantId()} AND id IN (SELECT value FROM json_each(${list}))`;
    return true;
  });
}

/** Names of the categories that can be ordered at `at`: not hidden and inside their weekly window. */
export async function openCategoryNames(at = new Date()): Promise<Set<string>> {
  const rows: MenuCategory[] =
    await sql`SELECT name,hidden,schedule_enabled AS "scheduleEnabled",days,from_time AS "fromTime",to_time AS "toTime" FROM menu_categories WHERE tenant_id=${tenantId()}`;
  const now = berlinParts(at);
  return new Set(
    rows.filter((c) => isCategoryOpen({ ...c, days: Array.isArray(c.days) ? c.days : [] }, now)).map((c) => c.name),
  );
}
