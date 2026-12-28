// Keep the existing coarse-pointer utilities and hand-written media rules in
// sync with the React touch-layout hook. This runs on scoped, compiled newsroom
// CSS only (not Payload or the public site). The ChromeOS marker is rendered
// server-side, so even the first paint is compact. Other devices keep the
// native media query, and viewport-only branches remain independent.
const COARSE = /^\(any-pointer:\s*coarse\)$/;

module.exports = function adaptTouchLayout(root) {
  const coarseRules = [];
  root.walkAtRules("media", (media) => {
    const queries = media.params.split(",").map(query => query.trim());
    if (queries.some(query => COARSE.test(query))) coarseRules.push({ media, queries });
  });
  for (const { media, queries } of coarseRules) {
    const otherQueries = queries.filter(query => !COARSE.test(query));
    const native = media.clone({ params: "(any-pointer: coarse)" });
    const touch = media.clone();
    const qualify = (rule, condition) => {
      rule.walkRules(child => {
        child.selectors = child.selectors.map(selector => `:where(html${condition}) ${selector}`);
      });
    };
    qualify(native, ":not(:has(#byline-chromebook-input))");
    qualify(touch, '[data-byline-input-mode="touch"]');
    media.before(native);
    media.before(touch.nodes);
    if (otherQueries.length) media.params = otherQueries.join(", ");
    else media.remove();
  }
};
