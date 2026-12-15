import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ForgotEmailPage from "@/app/(auth)/forgot-email/page";

const postMock = vi.hoisted(() => vi.fn());
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const configState = vi.hoisted(() => ({
  config: {
    emailLogin: true,
    mobileLogin: true,
    emailOtpAvailable: true,
    mobileOtpAvailable: false,
    registrationAvailable: true,
    passwordLoginAvailable: true,
    googleLogin: false,
    demoMode: false,
  } as { mobileOtpAvailable: boolean } | null,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiClient: { post: postMock } };
});

vi.mock("@/lib/auth-config", () => ({
  useAuthConfig: () => ({ config: configState.config, loading: false }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("sonner", () => ({ toast: toastMocks }));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  return {
    motion: {
      div: ({ children }: { children: import("react").ReactNode }) =>
        React.createElement("div", null, children),
    },
  };
});

function enterMobile(mobile = "9876543210") {
  fireEvent.change(screen.getByLabelText("Registered mobile number"), {
    target: { value: mobile },
  });
  fireEvent.click(screen.getByRole("button", { name: /send verification code/i }));
}

function fillCode(code: string) {
  for (let index = 0; index < code.length; index += 1) {
    fireEvent.change(screen.getByLabelText(`Digit ${index + 1} of 6`), {
      target: { value: code[index] },
    });
  }
}

describe("forgot email recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configState.config = {
      emailLogin: true,
      mobileLogin: true,
      emailOtpAvailable: true,
      mobileOtpAvailable: true,
      registrationAvailable: true,
      passwordLoginAvailable: true,
      googleLogin: false,
      demoMode: false,
    } as never;
    postMock.mockResolvedValue({ success: true });
  });

  it("requests a recovery code with the normalized mobile number", async () => {
    render(<ForgotEmailPage />);

    enterMobile("98765 43210");

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith(
        "/api/v1/auth/forgot-email",
        { countryCode: "+91", mobile: "9876543210" },
        { skipAuth: true },
      ),
    );
    expect(await screen.findByLabelText("Digit 1 of 6")).toBeTruthy();
  });

  it("shows the masked email only after successful verification", async () => {
    postMock
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true, maskedEmail: "j***@gmail.com" });

    render(<ForgotEmailPage />);
    enterMobile();
    await waitFor(() => expect(screen.getByLabelText("Digit 1 of 6")).toBeTruthy());

    fillCode("123456");
    fireEvent.click(screen.getByRole("button", { name: /verify number/i }));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith(
        "/api/v1/auth/forgot-email/verify",
        { countryCode: "+91", mobile: "9876543210", code: "123456" },
        { skipAuth: true },
      ),
    );
    expect(await screen.findByText("j***@gmail.com")).toBeTruthy();
    expect(screen.queryByText("jane.doe@gmail.com")).toBeNull();
  });

  it("disables recovery when SMS delivery is unavailable", () => {
    configState.config = { ...configState.config!, mobileOtpAvailable: false } as never;
    render(<ForgotEmailPage />);

    expect(screen.getByRole("alert").textContent).toMatch(/SMS delivery is not configured/i);
    expect(screen.getByRole("button", { name: /send verification code/i })).toHaveProperty(
      "disabled",
      true,
    );
    expect(postMock).not.toHaveBeenCalled();
  });
});
