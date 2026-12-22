import { expect, type Locator, test } from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";
import { extractLink, waitForEmail } from "./support/outbox";
import { writeSamplePdf } from "./support/sample-pdf";

// The setup project (admin.setup.ts) creates the administrator.

const SIGNER_EMAIL = "drew.drawn@example.com";

/** The box around the ink on the drawing pad, in canvas pixels. */
function inkOnPad(pad: Locator) {
  return pad.evaluate((element) => {
    const { height, width } = element as HTMLCanvasElement;
    const { data } = (element as HTMLCanvasElement)
      .getContext("2d")!
      .getImageData(0, 0, width, height);
    let [left, top, right, bottom] = [width, height, 0, 0];

    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 32) {
        const pixel = (index - 3) / 4;

        left = Math.min(left, pixel % width);
        right = Math.max(right, pixel % width);
        top = Math.min(top, Math.floor(pixel / width));
        bottom = Math.max(bottom, Math.floor(pixel / width));
      }
    }

    return {
      height: bottom - top + 1,
      left,
      padHeight: height,
      padWidth: width,
      top,
      width: right - left + 1,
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

    await page.getByLabel("Signer 1 name").fill("Drew Drawn");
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

    await signerPage.mouse.move(box.x + 40, box.y + 60);
    await signerPage.mouse.down();
    await signerPage.mouse.move(box.x + 70, box.y + 40);
    await signerPage.mouse.move(box.x + 100, box.y + 70);
    await signerPage.mouse.move(box.x + 150, box.y + 50);
    await signerPage.mouse.up();
    drawn = await inkOnPad(pad);
  });

  await test.step("a look at another tab leaves it where it was drawn", async () => {
    await dialog.getByRole("tab", { name: "Type" }).click();
    await dialog.getByRole("tab", { name: "Draw" }).click();
    await expect.poll(() => inkOnPad(pad)).toEqual(drawn);
  });

  await test.step("the field gets the ink without the empty pad", async () => {
    await dialog.getByRole("button", { name: "Apply signature" }).click();
    await expect(dialog).toBeHidden();

    const image = await field
      .getByRole("img", { includeHidden: true })
      .evaluate(async (element) => {
        const preview = element as HTMLImageElement;

        await preview.decode();

        return { height: preview.naturalHeight, width: preview.naturalWidth };
      });

    // The ink with a margin of 8 pixels on each side.
    expect(image).toEqual({
      height: drawn.height + 16,
      width: drawn.width + 16,
    });
  });

  await test.step("opened again, it is centered at the size it was drawn", async () => {
    await field.click();
    await expect
      .poll(async () => {
        const ink = await inkOnPad(pad);

        return Math.max(
          Math.abs(ink.left + ink.width / 2 - ink.padWidth / 2),
          Math.abs(ink.top + ink.height / 2 - ink.padHeight / 2),
          Math.abs(ink.width - drawn.width),
          Math.abs(ink.height - drawn.height),
        );
      })
      .toBeLessThan(3);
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
