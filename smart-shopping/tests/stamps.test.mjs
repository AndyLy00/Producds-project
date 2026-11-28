// "Who did it" stamps are put in the sender's name (api/_stamps.js): an app cannot claim that
// someone else bought a product, completed a list or sent a shopper.
import assert from "node:assert/strict";
import { test } from "node:test";
import { trustStamps } from "../api/_stamps.js";

const item = (id, extra = {}) => ({ id, name: id, purchased: false, updatedAt: 1, ...extra });
const list = (items, extra = {}) => ({ id: "l", name: "Неделя", updatedAt: 1, items, ...extra });
const boris = "boris@example.com";

test("new stamps are put in the sender's name", () => {
  const stored = list([item("milk")]);
  const incoming = list(
    [item("milk", { purchased: true, purchasedBy: "boss@example.com" }), item("bread", { addedBy: "boss@example.com" })],
    { completedAt: 5, completedBy: "boss@example.com", shopper: { email: "anna@example.com", by: "boss@example.com", at: 9 } },
  );
  const honest = trustStamps(incoming, stored, boris);
  assert.equal(honest.items[0].purchasedBy, boris);
  assert.equal(honest.items[1].addedBy, boris);
  assert.equal(honest.completedBy, boris);
  assert.deepEqual(honest.shopper, { email: "anna@example.com", by: boris, at: 9 });
});

test("stamps the list already had are kept, whoever sends them", () => {
  const shopper = { email: "boris@example.com", by: "anna@example.com", at: 9 };
  const stored = list([item("milk", { addedBy: "anna@example.com", purchased: true, purchasedBy: "anna@example.com" })], { shopper, completedAt: 5, completedBy: "anna@example.com" });
  const incoming = list([item("milk", { addedBy: "boss@example.com", purchased: true, purchasedBy: "anna@example.com" })], { shopper: { ...shopper, by: "boss@example.com" }, completedAt: 5, completedBy: "anna@example.com" });
  const honest = trustStamps(incoming, stored, boris);
  assert.equal(honest.items[0].addedBy, "anna@example.com");
  assert.equal(honest.items[0].purchasedBy, "anna@example.com");
  assert.equal(honest.completedBy, "anna@example.com");
  assert.deepEqual(honest.shopper, shopper);
});

test("a new list is the sender's own", () => {
  const honest = trustStamps(list([item("milk", { addedBy: "boss@example.com" })]), undefined, boris);
  assert.equal(honest.items[0].addedBy, boris);
  assert.equal(trustStamps(list([item("milk")]), undefined, boris).items[0].addedBy, undefined);
});
