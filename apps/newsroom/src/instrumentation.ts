/** Runs once when the Next server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startEmbeddedCollaboration } = await import("./collab/embedded");
    // Not awaited: the newsroom serves even while, or if, this can't start.
    void startEmbeddedCollaboration();
  }
}
