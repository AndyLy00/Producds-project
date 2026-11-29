// Kitchen appliances and tools a recipe may need, and that "What can I cook?" asks about
// (src/app/useFeed.ts, api/_feed.js). Stored by these ids; the app shows them in its language.

export const APPLIANCES = ["oven", "stove", "microwave", "multicooker", "blender", "mixer", "food-processor", "air-fryer", "grill", "toaster"];
export const TOOLS = ["frying-pan", "pot", "baking-dish", "grater", "rolling-pin", "sieve", "whisk"];
export const EQUIPMENT = [...APPLIANCES, ...TOOLS];

// Known ids only, each once, in the order of the lists above.
export function cleanEquipment(values) {
  if (!Array.isArray(values)) return [];
  return EQUIPMENT.filter((id) => values.includes(id));
}
