import { type Browser, expect, type Page, test } from "@playwright/test";

const API = "/api/guilds/1100000000000000001";
const COLUMNS = ["item_name", "available", "quantity_total", "checked_out", "location", "subteam", "point_of_contact", "purchase_order", "description"];
const WIDTHS = [240, 130, 80, 100, 150, 190, 140, 180, 320];

async function open(browser: Browser, user: string, options = {}): Promise<Page> {
  const page = await (await browser.newContext(options)).newPage();
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.goto("/");
  await page.getByText("Log in with Discord").click();
  await page.getByRole("link", { name: user }).click();
  await expect(page.getByText(/\d+ items?$|of \d+/).first()).toBeAttached();
  return page;
}

const unique = (word: string) => `${word}${Math.random().toString(36).slice(2, 9)}`;

/** Makes a test's own items, whose names all start with the tag, and filters the grid down to them. */
async function withItems(pages: Page[], tag: string, suffixes: string[]): Promise<number[]> {
  const ids: number[] = [];
  const names = suffixes.map((suffix) => `${tag} ${suffix}`);
  for (const item_name of names) {
    const response = await pages[0]!.request.post(`${API}/items`, {
      headers: { Origin: new URL(pages[0]!.url()).origin },
      data: { item_name, quantity: 5, location: "Start", subteam: "mechanical", point_of_contact: "900000000000000001", purchase_order: "PO" },
    });
    expect(response.status()).toBe(201);
    ids.push((await response.json()).id);
  }
  for (const page of pages) {
    await page.getByLabel("Search inventory").fill(tag);
    await expect(page.getByText(new RegExp(`^${names.length} items?$`))).toBeVisible();
    await expect(cell(page, "item_name", 0)).toHaveText(names[0]!);
  }
  return ids;
}

// The grid mirrors its visible cells in the DOM for screen readers. Column 0 is the row number.
const cell = (page: Page, column: string, row: number) =>
  page.getByTestId(`glide-cell-${COLUMNS.indexOf(column) + 1}-${row}`);

async function point(page: Page, column: string, row: number): Promise<[number, number]> {
  const grid = (await page.locator(".grid").boundingBox())!;
  const x = WIDTHS.slice(0, COLUMNS.indexOf(column)).reduce((sum, width) => sum + width, 40);
  return [grid.x + x + 30, grid.y + 34 + row * 32 + 16];
}
const click = async (page: Page, column: string, row: number) => page.mouse.click(...(await point(page, column, row)));

async function type(page: Page, column: string, row: number, text: string) {
  await click(page, column, row);
  await page.waitForTimeout(100);
  // Fast for a person. The grid can drop keys that arrive only a few milliseconds apart.
  await page.keyboard.type(text, { delay: 20 });
  await page.waitForTimeout(20);
  await page.keyboard.press("Enter");
}

async function paste(page: Page, text: string) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press("Control+v");
}

test("edits and cursors appear live for others", async ({ browser }) => {
  const [alice, bob] = await Promise.all([open(browser, "alice"), open(browser, "bob")]);
  await withItems([alice, bob], unique("Live"), ["one"]);
  await expect(bob.locator(".avatar[title=alice]")).toBeVisible();

  await type(alice, "location", 0, "Hangar");
  await expect(cell(bob, "location", 0)).toHaveText("Hangar");

  // Different cells in the same row, at the same time
  await Promise.all([type(alice, "purchase_order", 0, "PO-A"), type(bob, "description", 0, "From Bob")]);
  for (const page of [alice, bob]) {
    await expect(cell(page, "purchase_order", 0)).toHaveText("PO-A");
    await expect(cell(page, "description", 0)).toHaveText("From Bob");
  }

  // The same cell: everyone ends up agreeing
  await Promise.all([type(alice, "location", 0, "Alice's"), type(bob, "location", 0, "Bob's")]);
  await expect(async () => {
    const seen = await Promise.all([alice, bob].map((page) => cell(page, "location", 0).textContent()));
    expect(["Alice's", "Bob's"]).toContain(seen[0]);
    expect(seen[1]).toBe(seen[0]);
  }).toPass({ timeout: 5000 });
});

test("keeps every letter when the computer is slow", async ({ browser }) => {
  const page = await open(browser, "alice");
  await withItems([page], unique("Slow"), ["one"]);
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  // The first edit after loading is the slowest to open
  await type(page, "location", 0, "Hangar");
  await expect(cell(page, "location", 0)).toHaveText("Hangar");
  await type(page, "point_of_contact", 0, "carol");
  await expect(cell(page, "point_of_contact", 0)).toHaveText("carol");
});

test("letters typed on a cell that's out of view don't land in another", async ({ browser }) => {
  const page = await open(browser, "alice");
  await click(page, "location", 0);
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(300);
  await page.keyboard.type("stray", { delay: 20 });
  // Nothing opens, because the selected cell can't be seen
  const editor = page.locator("#portal textarea");
  await expect(editor).toHaveCount(0);

  await click(page, "location", 2);
  await page.waitForTimeout(100);
  await page.keyboard.type("Bay", { delay: 20 });
  await expect(editor).toHaveValue("Bay");
});

test("rejects bad input, and undoes and redoes", async ({ browser }) => {
  const page = await open(browser, "alice");
  await withItems([page], unique("Undo"), ["one"]);
  await type(page, "quantity_total", 0, "many");
  await expect(page.getByText("Total must be a whole number")).toBeVisible();
  await expect(cell(page, "quantity_total", 0)).toHaveText("5");

  await type(page, "quantity_total", 0, "9");
  await expect(cell(page, "available", 0)).toHaveText("9");
  await page.keyboard.press("Control+z");
  await expect(cell(page, "quantity_total", 0)).toHaveText("5");
  await page.keyboard.press("Control+y");
  await expect(cell(page, "quantity_total", 0)).toHaveText("9");
});

test("pastes a block, including new rows and names", async ({ browser }) => {
  const page = await open(browser, "alice");
  const tag = unique("Block");
  await withItems([page], tag, ["a", "b"]);
  await click(page, "location", 0);
  await paste(page, "Bay 7\tAutonomy\tbob\tPO-7\nBay 8\tOperations\t@carol\tPO-8");
  await expect(cell(page, "point_of_contact", 0)).toHaveText("bob");
  await expect(cell(page, "point_of_contact", 1)).toHaveText("carol");
  await expect(cell(page, "subteam", 1)).toHaveText("Operations");

  await page.getByRole("button", { name: "Add item" }).click();
  await paste(page, `${tag} c\t\t3\t\tBay 9\tElectrical\talice\tPO-9\n${tag} d\t\t4\t\tBay 9\tElectrical\talice\tPO-9`);
  await expect(page.getByText("4 items")).toBeVisible();
  await expect(cell(page, "item_name", 3)).toHaveText(`${tag} d`);
});

test("a new row saves once its required cells are filled", async ({ browser }) => {
  const [alice, bob] = await Promise.all([open(browser, "alice"), open(browser, "bob")]);
  const tag = unique("New");
  await withItems([alice, bob], tag, ["first"]);
  await type(alice, "item_name", 1, `${tag} second`);
  await type(alice, "quantity_total", 1, "2");
  await type(alice, "location", 1, "Bay 3");
  await type(alice, "subteam", 1, "auto");
  await type(alice, "point_of_contact", 1, "car");
  await expect(bob.getByText("1 item", { exact: true })).toBeVisible();
  await type(alice, "purchase_order", 1, "PO-3");
  await expect(cell(bob, "item_name", 1)).toHaveText(`${tag} second`);
  await expect(cell(bob, "point_of_contact", 1)).toHaveText("carol");
  await expect(cell(alice, "item_name", 2)).toHaveText("");
});

test("checks out and returns from the grid", async ({ browser }) => {
  const [alice, bob] = await Promise.all([open(browser, "alice"), open(browser, "bob")]);
  const tag = unique("Quick");
  await withItems([alice, bob], tag, ["drill"]);
  const popup = alice.getByRole("dialog", { name: `${tag} drill` });

  await click(alice, "available", 0);
  await popup.getByRole("button", { name: "More" }).click();
  await popup.getByRole("button", { name: "Check out" }).click();
  await expect(popup).toBeHidden();
  await expect(cell(bob, "available", 0)).toHaveText("3");

  await click(alice, "checked_out", 0);
  await expect(popup.getByRole("button", { name: "Return" })).toBeFocused();
  await alice.keyboard.press("Enter");
  await expect(popup).toBeHidden();
  await expect(cell(bob, "available", 0)).toHaveText("5");

  // Closes with Escape or a click elsewhere, and opens from the keyboard
  await click(alice, "available", 0);
  await expect(popup.getByLabel("Quantity")).toBeFocused();
  await alice.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await alice.keyboard.press("Enter");
  await expect(popup).toBeVisible();
  await click(alice, "description", 5);
  await expect(popup).toBeHidden();
});

test("checks out, returns and deletes from the panel", async ({ browser }) => {
  const [alice, bob] = await Promise.all([open(browser, "alice"), open(browser, "bob")]);
  const tag = unique("Borrowed");
  await withItems([alice, bob], tag, ["drill"]);
  await click(alice, "available", 0);
  await alice.getByRole("button", { name: "Details" }).click();
  const panel = alice.getByRole("complementary", { name: `${tag} drill` });
  await panel.getByLabel("Quantity").fill("2");
  await panel.getByRole("button", { name: "Check out" }).click();
  await expect(cell(bob, "available", 0)).toHaveText("3");
  await expect(panel.getByRole("button", { name: "Delete item" })).toBeDisabled();

  await panel.getByRole("button", { name: "Return" }).click();
  await expect(cell(bob, "available", 0)).toHaveText("5");
  await panel.getByRole("button", { name: "Delete item" }).click();
  await alice.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(bob.getByText("0 items")).toBeVisible();
});

test("catches up after losing the connection", async ({ browser }) => {
  const [alice, bob] = await Promise.all([open(browser, "alice"), open(browser, "bob")]);
  const tag = unique("Offline");
  const [id] = await withItems([alice, bob], tag, ["one"]);
  // Playwright's offline mode doesn't cut open sockets, so go through a proxy that can
  let connected = true;
  const carolContext = await browser.newContext();
  await carolContext.routeWebSocket(/\/ws\//, (ws) => {
    if (!connected) return void ws.close();
    const server = ws.connectToServer();
    drop = () => {
      connected = false;
      void ws.close();
      void server.close();
    };
  });
  let drop = () => {};
  const carol = await carolContext.newPage();
  await carol.goto("/");
  await carol.getByText("Log in with Discord").click();
  await carol.getByRole("link", { name: "carol" }).click();
  await carol.getByLabel("Search inventory").fill(tag);
  await expect(cell(carol, "location", 0)).toHaveText("Start");

  drop();
  await expect(carol.getByText("Reconnecting…")).toBeVisible();
  const changed = await alice.request.patch(`${API}/items/${id}`, {
    headers: { Origin: new URL(alice.url()).origin },
    data: { location: "While away" },
  });
  expect(changed.ok()).toBe(true);
  connected = true;
  await expect(cell(carol, "location", 0)).toHaveText("While away", { timeout: 10_000 });
  await expect(carol.getByText("Reconnecting…")).toBeHidden();
});

test("works on a phone", async ({ browser }) => {
  const page = await open(browser, "carol", { viewport: { width: 390, height: 780 } });
  await page.getByLabel("Search inventory").fill("Telemetry radio 7");
  await page.getByRole("button", { name: /Telemetry radio 7/ }).click();
  await page.getByRole("button", { name: "Check out" }).click();
  await expect(page.getByText("6 of 7 available")).toBeVisible();
  await page.getByRole("button", { name: "Return" }).click();
  await expect(page.getByText("7 of 7 available")).toBeVisible();
});
