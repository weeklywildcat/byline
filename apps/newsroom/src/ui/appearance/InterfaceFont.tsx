"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { SYSTEM_FONT_STACK, type InterfaceFont } from "../../domain/interface-font";

const InterfaceFontContext = createContext<{ font: InterfaceFont; setFont: (font: InterfaceFont) => void }>({ font: "geist", setFont: () => {} });

export const useInterfaceFont = () => useContext(InterfaceFontContext);

/**
 * Applies the account's font. `initial` comes from the server, so the first
 * paint is already right; sign-in and sign-out reload the page. The design
 * system reads `--byline-font-sans` and falls back to Geist without it.
 */
export function InterfaceFontProvider({ initial, children }: { initial: InterfaceFont; children?: ReactNode }) {
  const [font, setFont] = useState(initial);
  return (
    <InterfaceFontContext.Provider value={{ font, setFont }}>
      {font === "system" ? <style>{`:root{--byline-font-sans:${SYSTEM_FONT_STACK}}`}</style> : null}
      {children}
    </InterfaceFontContext.Provider>
  );
}
