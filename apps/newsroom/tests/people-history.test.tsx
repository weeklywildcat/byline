// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { peopleHistory } from "../src/ui/people/people-history";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

describe("embedded People history", () => {
  it("preserves unsaved profile work when moving Forward to a Site tab without the Navigation API", async () => {
    window.history.replaceState(null, "", "/admin/site?tab=people&person=12");
    const ask = vi.fn();
    function Editor() {
      peopleHistory.useGuard({ dirty: () => true, ask, location: window.location.search });
      return null;
    }
    // Leave a clean profile, then return to edit it.
    peopleHistory.push("/admin/site?tab=publication");
    window.history.back();
    await settle();
    expect(window.location.search).toBe("?tab=people&person=12");
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Editor />));
      window.history.forward();
      await settle();
      expect(window.location.search).toBe("?tab=people&person=12");
      expect(ask).toHaveBeenCalledTimes(1);
      ask.mock.calls[0]![0]();
      await settle();
      expect(window.location.search).toBe("?tab=publication");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
