/**
 * lira-web-095 — LIRA-382 → LIRA-412: rounding a fee payout UP by a few
 * cents, typed on the real web screen (specs/382-payout-extra-less, SC-002;
 * specs/412-discount-extra-everywhere T037).
 *
 * Rule 24 rewrite (2026-12-06): on a FEE payout (OMT / Whish cash receive,
 * Exchange payout) LIRA-412 replaced the LIRA-382 "− Less | + Extra" line
 * with the shared "− Discount | + Extra" line (`payout-adjust-line`). Handing
 * out more is now the Discount side. The old premise is kept as a guard:
 * `payout-extra-less` is NOT drawn on this screen.
 *
 * An OMT system RECEIVE of $102.90 paid out in cash. The cashier types 0.10
 * in "− Discount": the payment line becomes $103.00 and the receive is saved.
 *   1. the request carries `rounding_given_usd: 0.1`, `payout_adjustment:
 *      true` and a $103.00 cash leg;
 *   2. the cash leg's drawer moved by −$103.00 (delta, rule 15);
 *   3. one new "Discount given" expense of $0.10 exists, and the Expenses
 *      page shows it.
 * No screenshot any more: the 1.35.0 What's new picture of the old line is a
 * released image and stays as it shipped (the new line's picture is saved by
 * lira-web-111).
 *
 * The no-fee payouts (Hold pickup, session payout, Top-up) keep the
 * LIRA-382 line; this file never covered them.
 *
 * Rows are found by identity (the receive's reference, the expense id that
 * did not exist before), never by position (rule 15).
 */
import { test, expect } from "./fixtures";
import {
  drawers,
  expectLegMovedDrawer,
  expectMoved,
  findTxn,
  getJson,
  lastTxnId,
  openShopDay,
  payAmount,
  payMethod,
  phoneOf,
  waitPost,
} from "./shopDayHelpers";

interface ExpenseRow {
  id: number;
  category: string;
  amount_usd: number;
  is_refunded?: number;
  status?: string;
}

async function discountExpenses(
  day: Awaited<ReturnType<typeof openShopDay>>,
): Promise<ExpenseRow[]> {
  const r = await getJson<{ success: boolean; expenses?: ExpenseRow[] }>(
    day,
    "/api/expenses/today",
  );
  expect(r.success, JSON.stringify(r)).toBeTruthy();
  return (r.expenses ?? []).filter(
    (e) =>
      e.category === "Discount given" &&
      Math.abs(e.amount_usd - 0.1) < 0.001 &&
      !e.is_refunded &&
      (e.status ?? "active") === "active",
  );
}

test("LIRA-382/412 payout '− Discount' 0.10 on an OMT receive of $102.90: pays $103.00, books Discount given 0.10 (no LIRA-382 line on a fee payout)", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const day = await openShopDay(browser);
  const { page } = day;
  const ref = `PXL-${day.stamp}`;

  await page.goto("/#/omt-whish");
  const omtReceive = page.getByRole("button", { name: /OMT\s*↓/ });
  await expect(omtReceive).toBeVisible({ timeout: 20_000 });
  await omtReceive.click();

  await page.getByPlaceholder("0.00").nth(0).fill("102.90");
  await page.locator("#service-receiver-name").fill(`Extra Spec ${day.stamp}`);
  await page.getByPlaceholder("Receiver phone").fill(phoneOf(day, 9));
  await page.getByPlaceholder("Optional").first().fill(ref);
  await payMethod(page, 0).selectOption("CASH");

  // The shared line sits under the total, empty by default; the LIRA-382
  // line is not drawn on this fee payout (rule 24 guard).
  const line = page.getByTestId("payout-adjust-line");
  await expect(line).toBeVisible();
  await expect(page.getByTestId("payout-extra-less")).toHaveCount(0);
  const field = line.locator('input[inputmode="decimal"]');
  await expect(field).toHaveValue("");

  const before = await lastTxnId(day);
  const d0 = await drawers(day);
  const expBefore = new Set((await discountExpenses(day)).map((e) => e.id));

  const discount = line.getByTestId("discount-mode-discount");
  if (
    (await discount.count()) > 0 &&
    (await discount.getAttribute("aria-pressed")) !== "true"
  ) {
    await discount.click();
  }
  await field.fill("0.10");
  await field.blur();
  await expect(payAmount(page, 0)).toHaveValue(/^103(\.00?)?$/);

  const res = waitPost(page, "/api/services/transactions");
  await page.getByRole("button", { name: "Record Receive" }).click();
  const { body, request } = await res;
  expect(body.success, JSON.stringify(body)).toBeTruthy();
  expect(request.rounding_given_usd, JSON.stringify(request)).toBe(0.1);
  expect(request.payout_adjustment, JSON.stringify(request)).toBe(true);
  expect(request.kept_change_usd, JSON.stringify(request)).toBeUndefined();
  expect(request.payments, JSON.stringify(request)).toEqual([
    expect.objectContaining({
      method: "CASH",
      currencyCode: "USD",
      amount: 103,
    }),
  ]);

  await findTxn(
    day,
    before,
    "omt_whish_transfer",
    (t) => t.details?.reference === ref,
  );
  // The $103.00 left its drawer — by exactly the legs (delta, rule 15).
  const drawer = await expectLegMovedDrawer(
    day,
    before,
    d0,
    "CASH",
    "USD",
    103,
    -1,
  );
  // Exactly −103.00 — the discount expense is not a second drawer move.
  expectMoved(await drawers(day), d0, drawer, "USD", -103);

  // One new $0.10 "Discount given" expense, by identity.
  const added = (await discountExpenses(day)).filter(
    (e) => !expBefore.has(e.id),
  );
  expect(added, JSON.stringify(added)).toHaveLength(1);

  // …and the Expenses page shows it (its History window lists the rows).
  await page.goto("/#/expenses");
  await page.getByRole("button", { name: "History" }).click();
  await expect(
    page
      .locator("tr", { hasText: "Discount given" })
      .filter({ hasText: "0.10" })
      .first(),
  ).toBeVisible({ timeout: 20_000 });

  await day.context.close();
});
