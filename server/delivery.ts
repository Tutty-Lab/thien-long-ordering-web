// Where a shop delivers and what it takes for it. Pure rules, no database.

/** One postcode the shop delivers to. */
export type DeliveryArea = {
  zip: string;
  place: string;
  feeCents: number;
  /** The dishes have to be worth this much, before any discount. */
  minOrderCents: number;
  /** From this much on the fee falls away; null: never. */
  freeFromCents: number | null;
  /** How long the driver is on the way. */
  minutes: number;
};

export const areaOf = (areas: DeliveryArea[], zip: string) => areas.find((area) => area.zip === zip);
export const feeFor = (area: DeliveryArea, subtotalCents: number) =>
  area.freeFromCents !== null && subtotalCents >= area.freeFromCents ? 0 : area.feeCents;

/** Street, town and what helps to find the door, one line each. The first two are what a map understands. */
export const addressLines = (to: { street: string; zip: string; extra: string }, area: DeliveryArea) =>
  [to.street, `${to.zip} ${area.place}`, to.extra].filter(Boolean).join('\n');
