import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { MessageText } from "./MessageText";

const show = (text: string) => render(<MemoryRouter><p>{<MessageText text={text} />}</p></MemoryRouter>);

describe("MessageText", () => {
  it("a relative path becomes an in-app link", () => {
    show("Riprova domani, oppure [passa al piano Completo](/account/piano) per non avere limiti.");
    const a = screen.getByRole("link", { name: "passa al piano Completo" });
    expect(a.getAttribute("href")).toBe("/account/piano");
  });
  it("external and protocol-relative targets stay plain text", () => {
    const { container } = show("[x](https://evil) e [y](//evil) e [z](javascript:alert(1))");
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toBe("[x](https://evil) e [y](//evil) e [z](javascript:alert(1))");
  });
});
