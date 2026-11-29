// "What can I cook?": the products and kitchen equipment the user has (src/app/useFeed.ts). The
// feed then shows the recipes that fit, with what is left to buy.
import { Cross2Icon, MagicWandIcon, PlusIcon } from "@radix-ui/react-icons";
import { useMemo, useState } from "react";
import { KeyboardInput } from "../../mobile";
import { alive } from "../../model";
import { t } from "../../i18n";
import { FormError, SheetClose, keepFocus, type SheetProps } from "../ui";
import { EquipmentPicker } from "./ProfileSheets";

const same = (a: string, b: string) => a.toLocaleLowerCase("ru") === b.toLocaleLowerCase("ru");

export function CookSheet({ app }: SheetProps<"cook">) {
  const { feed, keyboard } = app;
  const { pantry } = feed;
  const [typed, setTyped] = useState("");

  // Quick picks: what was just bought (ticked in a list) and the favorites.
  const suggestions = useMemo(() => {
    const names: string[] = [];
    for (const list of app.activeLists) for (const item of alive(list.items)) if (item.purchased) names.push(item.name);
    for (const item of app.favorites) names.push(item.name);
    return [...new Map(names.map((name) => [name.toLocaleLowerCase("ru"), name])).values()]
      .filter((name) => !pantry.products.some((product) => same(product, name)))
      .slice(0, 16);
  }, [app.activeLists, app.favorites, pantry.products]);

  const add = (names: string[]) => feed.setPantry((previous) => ({
    ...previous,
    products: [...previous.products, ...names.map((name) => name.trim()).filter((name) => name && !previous.products.some((product) => same(product, name)))].slice(0, 60),
  }));
  // Several products can be typed at once, separated by commas.
  const addTyped = () => {
    add(typed.split(/[,;\n]/));
    setTyped("");
  };

  return (
    <div className="sheet-form" onPointerDown={keepFocus}>
      <SheetClose app={app} />
      <section className="sheet-section">
        <p className="settings-label">{t("ЧТО ЕСТЬ ИЗ ПРОДУКТОВ")}</p>
        <form className="cook-add" onSubmit={(event) => { event.preventDefault(); addTyped(); }}>
          <KeyboardInput aria-label={t("Продукт")} placeholder={t("Например: курица, рис, лук")} value={typed} onChange={(event) => setTyped(event.target.value)} onBlur={() => keyboard.hide()} enterKeyHint="done" />
          <button type="submit" className="secondary-button" disabled={!typed.trim()} aria-label={t("Добавить")}><PlusIcon /></button>
        </form>
        {pantry.products.length > 0 && (
          <div className="chip-wrap">
            {pantry.products.map((product) => (
              <span className="chip" key={product}>
                <span>{product}</span>
                <button type="button" aria-label={t("Убрать {name}", { name: product })} onClick={() => feed.setPantry((previous) => ({ ...previous, products: previous.products.filter((entry) => entry !== product) }))}><Cross2Icon /></button>
              </span>
            ))}
          </div>
        )}
        {suggestions.length > 0 && <>
          <p className="sheet-hint">{t("Из ваших списков — нажмите, чтобы добавить:")}</p>
          <div className="chip-wrap">{suggestions.map((name) => <button key={name} type="button" className="chip-button cook-suggestion" onClick={() => add([name])}><PlusIcon /> {name}</button>)}</div>
        </>}
        <p className="sheet-hint">{t("Соль, вода, перец и растительное масло считаются, что есть.")}</p>
      </section>

      <EquipmentPicker
        title={t("ЧТО ЕСТЬ ИЗ ТЕХНИКИ И ПОСУДЫ")}
        selected={pantry.equipment}
        onToggle={(id) => feed.setPantry((previous) => ({ ...previous, equipment: previous.equipment.includes(id) ? previous.equipment.filter((entry) => entry !== id) : [...previous.equipment, id] }))}
      />
      <p className="sheet-hint">{t("Если отметить технику, рецепты, которым нужна другая, не покажутся. Можно не отмечать.")}</p>

      <FormError app={app} />
      <div className="sheet-actions">
        <button type="button" className="primary-button" disabled={!pantry.products.length && !typed.trim()} onClick={() => { if (typed.trim()) addTyped(); feed.cookFromPantry(); }}><MagicWandIcon /> {t("Подобрать рецепты")}</button>
        {(pantry.products.length > 0 || pantry.equipment.length > 0) && <button type="button" className="destructive-button" onClick={() => feed.setPantry(() => ({ products: [], equipment: [] }))}>{t("Очистить всё")}</button>}
      </div>
    </div>
  );
}
