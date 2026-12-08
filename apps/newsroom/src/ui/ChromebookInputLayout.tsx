"use client";

import { trackInputLayout } from "@byline/newsroom-ui/lib/input-layout";
import { useEffect } from "react";

/** Mount once for the entire admin, including login and portaled surfaces. */
export function ChromebookInputLayout() {
  useEffect(trackInputLayout, []);
  return <span hidden id="byline-chromebook-input" />;
}
