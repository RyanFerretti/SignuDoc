import { expect, type Locator, test } from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";
import { extractLink, waitForEmail } from "./support/outbox";
import { writeSamplePdf } from "./support/sample-pdf";

// The setup project (admin.setup.ts) creates the administrator.

const SIGNER_EMAIL = "sam.small@example.com";

/** Where the ink is on the drawing pad, in CSS pixels. */
function inkOnPad(pad: Locator) {
  return pad.evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const { data } = canvas
      .getContext("2d")!
      .getImageData(0, 0, canvas.width, canvas.height);
    const xs: number[] = [];
    const ys: number[] = [];

    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 0) {
        const pixel = (index - 3) / 4;

        xs.push(pixel % canvas.width);
        ys.push(Math.floor(pixel / canvas.width));
      }
    }

    const span = (values: number[]) => {
      const low = values.reduce((a, b) => Math.min(a, b), Infinity);
      const high = values.reduce((a, b) => Math.max(a, b), -Infinity);

      return { middle: (low + high) / 2, size: high - low + 1 };
    };

    return {
      height: span(ys).size / devicePixelRatio,
      middleX: span(xs).middle / canvas.width,
      middleY: span(ys).middle / canvas.height,
      width: span(xs).size / devicePixelRatio,
    };
  });
}

test("a small drawn signature fills its field instead of keeping the empty pad around it", async ({
  browser,
  page,
}, testInfo) => {
  await test.step("the sender sends a signature field", async () => {
    await signInAsAdministrator(page);

    const pdfPath = await writeSamplePdf(testInfo.outputPath("drawn.pdf"));

    await page.goto("/envelopes/new");
    await page.getByLabel("Envelope title").fill("Small drawn signature");
    await page.getByLabel("Upload PDF").setInputFiles(pdfPath);
    await page.getByRole("button", { name: "Next ->" }).click();
    await expect(page).toHaveURL(/\/envelopes\/[^/]+\/signers$/);

    await page.getByLabel("Signer 1 name").fill("Sam Small");
    await page.getByLabel("Signer 1 email").fill(SIGNER_EMAIL);
    await page.getByRole("button", { name: "Next →" }).click();
    await expect(page).toHaveURL(/\/prepare$/);

    const placementTarget = page.getByLabel("Place Signature on page 1");

    await page.getByRole("button", { exact: true, name: "Signature" }).click();

    const box = await placementTarget.boundingBox();

    await placementTarget.click({
      position: { x: box!.width * 0.35, y: box!.height * 0.72 },
    });
    await expect(page.getByRole("status")).toHaveText("Saved");
    await page.getByRole("button", { name: "Next →" }).click();
    await expect(page).toHaveURL(/\/review$/);
    await page.getByRole("button", { name: "Send envelope" }).click();

    const confirmation = page.getByRole("dialog", {
      name: "Send this envelope?",
    });

    await confirmation.getByRole("checkbox").check();
    await confirmation.getByRole("button", { name: "Send now" }).click();
    await expect(page).toHaveURL(/\/envelopes\/[^/]+$/);
  });

  const invitation = await waitForEmail({
    template: "signing_invitation",
    to: SIGNER_EMAIL,
  });
  const signerContext = await browser.newContext({
    deviceScaleFactor: 2,
    viewport: { height: 900, width: 1440 },
  });
  const signerPage = await signerContext.newPage();
  const field = signerPage.getByRole("button", {
    exact: true,
    name: "Signature",
  });
  const dialog = signerPage.getByRole("dialog", { name: "Add your signature" });
  const pad = dialog.getByLabel("Draw signature canvas");
  let drawn: Awaited<ReturnType<typeof inkOnPad>>;

  await test.step("the signer draws a small signature in a corner of the pad", async () => {
    await signerPage.goto(extractLink(invitation.text, "/sign/"));

    const consent = signerPage.getByRole("dialog", { name: "Before you sign" });

    await consent
      .getByRole("checkbox", {
        name: "I agree to use electronic records and signatures",
      })
      .check();
    await consent.getByRole("button", { name: "Agree and continue" }).click();
    await expect(consent).toBeHidden();
    await field.click();
    await dialog.getByRole("tab", { name: "Draw" }).click();

    const box = (await pad.boundingBox())!;
    const at = (step: number) => ({
      x: box.x + 40 + step * 2,
      y: box.y + 60 + Math.sin(step / 3) * 14 * (1 - step / 80),
    });

    await signerPage.mouse.move(at(0).x, at(0).y);
    await signerPage.mouse.down();

    for (let step = 1; step <= 55; step += 1) {
      await signerPage.mouse.move(at(step).x, at(step).y);
    }

    await signerPage.mouse.up();
    drawn = await inkOnPad(pad);

    // A resize while drawing leaves the ink where the signer put it.
    await signerPage.setViewportSize({ height: 880, width: 1440 });
    await expect
      .poll(async () => Math.abs((await inkOnPad(pad)).middleX - drawn.middleX))
      .toBeLessThan(0.01);
  });

  await test.step("the field shows the ink without the pad", async () => {
    await dialog.getByRole("button", { name: "Apply signature" }).click();
    await expect(dialog).toBeHidden();

    const image = await field
      .getByRole("img", { includeHidden: true })
      .evaluate(async (element) => {
        const preview = element as HTMLImageElement;

        await preview.decode();

        return { height: preview.naturalHeight, width: preview.naturalWidth };
      });

    // The ink, with a margin of 4 px on each side, at two pixels per CSS px.
    expect(Math.abs(image.width / 2 - (drawn.width + 8))).toBeLessThan(2);
    expect(Math.abs(image.height / 2 - (drawn.height + 8))).toBeLessThan(2);
  });

  await test.step("opened again, it is centered on the pad at the size it was drawn", async () => {
    await field.click();
    await expect
      .poll(async () => Math.abs((await inkOnPad(pad)).middleX - 0.5))
      .toBeLessThan(0.02);

    const reopened = await inkOnPad(pad);

    expect(Math.abs(reopened.middleY - 0.5)).toBeLessThan(0.03);
    expect(Math.abs(reopened.width - drawn.width)).toBeLessThan(3);
    expect(Math.abs(reopened.height - drawn.height)).toBeLessThan(3);
    await dialog.getByRole("button", { name: "Apply signature" }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("the document is signed with it", async () => {
    await signerPage.getByRole("button", { name: "Finish" }).click();
    await signerPage
      .getByRole("dialog", { name: "Finish signing?" })
      .getByRole("button", { name: "Finish signing" })
      .click();
    await expect(signerPage).toHaveURL(/\/sign\/[^/]+\/done/);
  });

  await signerContext.close();
});
