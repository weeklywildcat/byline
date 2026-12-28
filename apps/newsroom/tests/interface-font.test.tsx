import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { locationFor, primaryLocationFor } from "../src/domain/navigation";
import { INTERFACE_FONT_PREFERENCES_KEY, resolveInterfaceFont } from "../src/domain/interface-font";
import { InterfaceFontProvider } from "../src/ui/appearance/InterfaceFont";
import { interfaceFontFor } from "../src/ui/appearance/interface-font-server";

const user = { id: 7, collection: "users" } as never;
const payloadWith = (docs: unknown[]) => {
  const find = vi.fn().mockResolvedValue({ docs });
  return { find, payload: { find, logger: { error: vi.fn() } } as never };
};

describe("interface font", () => {
  it("is Geist unless the account chose the system font", () => {
    for (const value of [undefined, null, {}, { font: "geist" }, { font: "comic" }, "system"]) expect(resolveInterfaceFont(value)).toBe("geist");
    expect(resolveInterfaceFont({ font: "system" })).toBe("system");
  });

  it("reads only the signed-in account's own preference", async () => {
    const { find, payload } = payloadWith([{ value: { font: "system" } }]);
    await expect(interfaceFontFor(payload, user)).resolves.toBe("system");
    expect(find.mock.calls[0]![0].where.and).toEqual([
      { key: { equals: INTERFACE_FONT_PREFERENCES_KEY } },
      { "user.relationTo": { equals: "users" } },
      { "user.value": { equals: 7 } }
    ]);
  });

  it("does not query when signed out, and falls back to Geist when the read fails", async () => {
    const { find, payload } = payloadWith([]);
    await expect(interfaceFontFor(payload, undefined as never)).resolves.toBe("geist");
    expect(find).not.toHaveBeenCalled();
    find.mockRejectedValueOnce(new Error("database down"));
    await expect(interfaceFontFor(payload, user)).resolves.toBe("geist");
  });

  it("overrides the design system's font only for the system choice, in the server render", () => {
    expect(renderToStaticMarkup(<InterfaceFontProvider initial="geist">x</InterfaceFontProvider>)).toBe("x");
    expect(renderToStaticMarkup(<InterfaceFontProvider initial="system">x</InterfaceFontProvider>)).toContain(":root{--byline-font-sans:-apple-system");
  });

  it("is a personal screen under Home", () => {
    expect(locationFor("/admin/appearance", "/admin")).toEqual([{ label: "Appearance" }]);
    expect(primaryLocationFor("/admin/appearance", "/admin")).toEqual(primaryLocationFor("/admin/security", "/admin"));
  });
});
