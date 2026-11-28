// "Who did it" in a list (src/model.ts): who added and who bought a product, who completed the
// list, who sent someone to the store. The app fills these in, but an app can send anything, so
// whatever a sync changes is put in the name of the account that sends it. Stamps the list
// already had are kept as they are.

export function trustStamps(incoming, stored, email) {
  const storedItems = new Map((stored?.items ?? []).map((item) => [item.id, item]));
  const items = incoming.items.map((item) => {
    const before = storedItems.get(item.id);
    const next = { ...item };
    // A new product is added by the sender; an existing one keeps who added it.
    if (before) {
      if (before.addedBy) next.addedBy = before.addedBy;
      else delete next.addedBy;
    } else if (next.addedBy) {
      next.addedBy = email;
    }
    // Who bought it changes only together with the product being bought by the sender.
    if (next.purchasedBy && next.purchasedBy !== before?.purchasedBy) next.purchasedBy = email;
    return next;
  });
  const list = { ...incoming, items };
  if (list.completedBy && list.completedBy !== stored?.completedBy) list.completedBy = email;
  // Sending someone to the store is done by the sender; an unchanged assignment stays.
  const sameShopper = list.shopper && stored?.shopper && list.shopper.at === stored.shopper.at && list.shopper.email === stored.shopper.email;
  if (list.shopper && !sameShopper) list.shopper = { ...list.shopper, by: email };
  if (sameShopper) list.shopper = stored.shopper;
  return list;
}
