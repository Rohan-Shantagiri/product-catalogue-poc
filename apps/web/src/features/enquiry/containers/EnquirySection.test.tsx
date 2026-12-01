// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { makeProductDto } from "../../../../test/factories";
import { renderCatalogue } from "../../../../test/render";
import { catalogueTestServer, endpoint } from "../../../../test/server";

const server = catalogueTestServer();
const product = makeProductDto("3", { title: "Canvas jacket" });
const accepted = { enquiryId: "56aa30c8-2196-4e2f-bff6-600b6edfa03b" };

async function openForm() {
  server.use(
    http.get(endpoint("/products/3"), () => HttpResponse.json(product)),
  );
  renderCatalogue("/products/3");
  const toggle = await screen.findByRole("button", {
    name: "Enquire about this product",
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "First name" }),
    ),
  );
}

function fillForm() {
  fireEvent.change(screen.getByRole("textbox", { name: "First name" }), {
    target: { value: "  Example  " },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Last name" }), {
    target: { value: "  Customer  " },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), {
    target: { value: "customer@example.com" },
  });
}

function problem(
  status: number,
  code: string,
  options: {
    errors?: { path: string; message: string }[];
    retryAfter?: string;
  } = {},
) {
  return HttpResponse.json(
    {
      type: "about:blank",
      title: "Request failed",
      status,
      code,
      errors: options.errors,
    },
    {
      status,
      headers: {
        "content-type": "application/problem+json",
        ...(options.retryAfter ? { "Retry-After": options.retryAfter } : {}),
      },
    },
  );
}

describe("AC Enquiry: inline form and delivery feedback", () => {
  it("focuses the form, prevents duplicate sends while pending and focuses the thank-you", async () => {
    let release = () => {};
    const gateway = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const send = vi.fn();
    server.use(
      http.post(endpoint("/enquiries"), async ({ request }) => {
        send(await request.json());
        await gateway;
        return HttpResponse.json(accepted, { status: 202 });
      }),
    );
    await openForm();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Send enquiry" }));
    const pending = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Sending…",
    });
    expect(pending.disabled).toBe(true);
    fireEvent.click(pending);
    await waitFor(() =>
      expect(send).toHaveBeenCalledExactlyOnceWith({
        productId: "3",
        firstName: "Example",
        lastName: "Customer",
        email: "customer@example.com",
        message: "",
      }),
    );
    release();
    const thanks = await screen.findByRole("status");
    expect(thanks.textContent).toContain("Thank you, Example Customer!");
    expect(thanks.textContent).toContain("Canvas jacket");
    expect(thanks.textContent).toContain("customer@example.com");
    expect(document.activeElement).toBe(thanks);
  });

  it("marks invalid fields and focuses the first one", async () => {
    await openForm();
    fireEvent.click(screen.getByRole("button", { name: "Send enquiry" }));
    const firstName = screen.getByRole("textbox", { name: "First name" });
    const lastName = screen.getByRole("textbox", { name: "Last name" });
    expect(firstName.getAttribute("autocomplete")).toBe("given-name");
    expect(lastName.getAttribute("autocomplete")).toBe("family-name");
    expect(
      firstName.compareDocumentPosition(lastName) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await waitFor(() =>
      expect(firstName.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(lastName.getAttribute("aria-invalid")).toBe("true");
    expect(firstName.getAttribute("aria-describedby")).toBeTruthy();
    expect(lastName.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.activeElement).toBe(firstName);
  });

  it("maps server field errors and keeps the entered values", async () => {
    server.use(
      http.post(endpoint("/enquiries"), () =>
        problem(400, "VALIDATION_FAILED", {
          errors: [
            { path: "email", message: "Use a different address." },
            {
              path: "lastName",
              message: "Check the spelling of your last name.",
            },
          ],
        }),
      ),
    );
    await openForm();
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Send enquiry" }));
    expect(await screen.findByText("Use a different address.")).toBeTruthy();
    const email = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Email",
    });
    expect(email.value).toBe("customer@example.com");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const lastName = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Last name",
    });
    expect(lastName.value).toBe("  Customer  ");
    expect(lastName.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("Check the spelling of your last name."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(lastName);
  });

  it.each([
    [422, "PRODUCT_NOT_FOUND", "This product is no longer available."],
    [429, "RATE_LIMITED", "Too many enquiries. Please try again in 2 minutes."],
    [
      502,
      "EMAIL_DELIVERY_FAILED",
      "We couldn't send your enquiry. Please try again.",
    ],
  ] as const)(
    "shows a recoverable message for %s",
    async (status, code, message) => {
      server.use(
        http.post(endpoint("/enquiries"), () =>
          problem(status, code, {
            retryAfter: status === 429 ? "120" : undefined,
          }),
        ),
      );
      await openForm();
      fillForm();
      fireEvent.click(screen.getByRole("button", { name: "Send enquiry" }));
      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "First name" })
          .value,
      ).toBe("  Example  ");
    },
  );
});
