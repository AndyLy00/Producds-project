// Names of the kitchen equipment a recipe may need (ids: shared/equipment.js).
import type { EquipmentId } from "../../shared/equipment.js";
import { t } from "../i18n";

export { APPLIANCES, TOOLS } from "../../shared/equipment.js";
export type { EquipmentId };

export function equipmentName(id: EquipmentId) {
  switch (id) {
    case "oven": return t("Духовка");
    case "stove": return t("Плита");
    case "microwave": return t("Микроволновка");
    case "multicooker": return t("Мультиварка");
    case "blender": return t("Блендер");
    case "mixer": return t("Миксер");
    case "food-processor": return t("Кухонный комбайн");
    case "air-fryer": return t("Аэрогриль");
    case "grill": return t("Гриль");
    case "toaster": return t("Тостер");
    case "frying-pan": return t("Сковорода");
    case "pot": return t("Кастрюля");
    case "baking-dish": return t("Форма для запекания");
    case "grater": return t("Тёрка");
    case "rolling-pin": return t("Скалка");
    case "sieve": return t("Сито");
    case "whisk": return t("Венчик");
  }
}
