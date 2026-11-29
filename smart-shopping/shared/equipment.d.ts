export type EquipmentId =
  | "oven" | "stove" | "microwave" | "multicooker" | "blender" | "mixer" | "food-processor" | "air-fryer" | "grill" | "toaster"
  | "frying-pan" | "pot" | "baking-dish" | "grater" | "rolling-pin" | "sieve" | "whisk";

export const APPLIANCES: EquipmentId[];
export const TOOLS: EquipmentId[];
export const EQUIPMENT: EquipmentId[];
export function cleanEquipment(values: unknown): EquipmentId[];
