import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { StaticConfigProvider } from "../../config/ConfigProvider";
import { testConfig } from "../../test/helpers";
import { FieldBox } from "../FieldBox/FieldBox";
import { PasswordInput } from "./PasswordInput";

describe("PasswordInput", () => {
  test("mostra e nasconde la password, inoltrando le proprietà dell'input", () => {
    render(
      <StaticConfigProvider config={testConfig()}>
        <FieldBox label="Password">{(id) => <PasswordInput id={id} autoComplete="new-password" minLength={8} required defaultValue="segreta1" />}</FieldBox>
      </StaticConfigProvider>,
    );
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input).toHaveAttribute("autocomplete", "new-password");
    expect(input).toHaveAttribute("minlength", "8");
    expect(input).toBeRequired();
    const show = screen.getByRole("button", { name: "Mostra password" });
    expect(show).toHaveAttribute("type", "button");
    expect(show).not.toHaveAttribute("aria-pressed");
    fireEvent.click(show);
    expect(input.type).toBe("text");
    expect(input.value).toBe("segreta1");
    const hide = screen.getByRole("button", { name: "Nascondi password" });
    expect(hide).not.toHaveAttribute("aria-pressed");
    fireEvent.click(hide);
    expect(input.type).toBe("password");
  });

  test("disabilitato: lo è anche il pulsante dell'occhio", () => {
    render(
      <StaticConfigProvider config={testConfig()}>
        <FieldBox label="Password">{(id) => <PasswordInput id={id} disabled />}</FieldBox>
      </StaticConfigProvider>,
    );
    expect(screen.getByRole("button", { name: "Mostra password" })).toBeDisabled();
  });
});
